// Keep ownership of the child. Dropping the worker cancels the subscription
// and any pending reconnect without leaving a background pactl process.
use std::{
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, BufReader, Lines},
    process::{Child, ChildStdout},
};

pub(super) struct Subscription {
    process: Child,
    events: Lines<BufReader<ChildStdout>>,
    delay: u64,
    opened: Instant,
}

impl Subscription {
    pub(super) fn open() -> Result<Self, String> {
        let mut process = crate::assistant::program("pactl")?
            .arg("subscribe")
            .env("LC_ALL", "C")
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "PulseAudio subscription failed")?;
        let pipe = process
            .stdout
            .take()
            .ok_or("Missing PulseAudio event stream")?;
        Ok(Self {
            process,
            events: BufReader::new(pipe).lines(),
            delay: 1,
            opened: Instant::now(),
        })
    }

    async fn reconnect(&mut self) {
        if self.opened.elapsed() >= Duration::from_secs(30) {
            self.delay = 1;
        }
        loop {
            tokio::time::sleep(Duration::from_secs(self.delay)).await;
            self.delay = (self.delay * 2).min(30);
            if let Ok(mut replacement) = Self::open() {
                replacement.delay = self.delay;
                *self = replacement;
                return;
            }
        }
    }

    pub(super) async fn repair_if_closed(&mut self) {
        if !matches!(self.process.try_wait(), Ok(None)) {
            self.reconnect().await;
        }
    }

    pub(super) async fn wait_for_change(&mut self) {
        while let Ok(Some(event)) = self.events.next_line().await {
            if event.contains("source-output") || event.contains("sink-input") {
                self.delay = 1;
                return;
            }
        }
        // After EOF always sample immediately on reconnect. The replacement
        // server may already have both streams and emit no further events.
        self.reconnect().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ownscreen_meetings::CallSignal;
    use std::{fs, os::unix::fs::PermissionsExt};
    // Run in a dedicated process so only this test sees the simulated audio server.
    #[test]
    fn subscription_recovers_without_a_second_event() {
        if std::env::var_os("OWNSCREEN_TEST_PULSE_WORKER").is_none() {
            let dir = tempfile::tempdir().unwrap();
            let fake = dir.path().join("pactl");
            fs::write(
                &fake,
                r#"#!/bin/sh
set -eu
if test "$1" = subscribe; then
  echo "$$" >> starts
  if test ! -e restarted; then
    while test ! -e ready; do sleep .05; done
    touch restarted
    exit 1
  fi
  exec sleep 45
fi
echo scan >> reads
if test ! -e restarted;then
  if test "$3" = sink-inputs;then touch ready;fi
  echo '[]';exit
fi
if test ! -e failed;then touch failed; exit 1;fi
echo '[{"corked":false,"properties":{"application.process.binary":"zoom"}}]'
"#,
            )
            .unwrap();
            fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .current_dir(dir.path())
                .env("PATH", format!("{}:/usr/bin:/bin", dir.path().display()))
                .env("OWNSCREEN_TEST_PULSE_WORKER", "1")
                .args([
                    "--exact",
                    "activity::pulse::tests::subscription_recovers_without_a_second_event",
                    "--nocapture",
                ])
                .status()
                .unwrap();
            assert!(status.success());
            assert!(dir.path().join("verified").is_file());
            return;
        }
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
                crate::activity::enable(true, move |name, signal| {
                    let _ = tx.send((name, signal));
                })
                .await
                .unwrap();
                let event = tokio::time::timeout(Duration::from_secs(15), rx.recv())
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(event, ("Zoom", CallSignal::Duplex));
                let reads = fs::read_to_string("reads").unwrap();
                tokio::time::sleep(Duration::from_millis(1200)).await;
                assert!(rx.try_recv().is_err());
                assert_eq!(fs::read_to_string("reads").unwrap(), reads);
                let pids = fs::read_to_string("starts").unwrap();
                assert_eq!(pids.lines().count(), 2);
                crate::activity::enable(false, |_, _| {}).await.unwrap();
                tokio::time::sleep(Duration::from_millis(300)).await;
                let pid = pids.lines().last().unwrap();
                assert!(!std::path::Path::new(&format!("/proc/{pid}")).exists());
                fs::write("verified", "ok").unwrap();
            });
    }
}
