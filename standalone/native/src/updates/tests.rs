use super::*;
use ed25519_dalek::{Signer, SigningKey};
use serde_json::json;
fn signed(version: &str, bytes: u64) -> (VerifyingKey, Vec<u8>) {
    let secret = SigningKey::from_bytes(&[7; 32]);
    let body=serde_json::to_vec(&json!({"product":"com.sternberg-consulting.ownscreen","version":version,"packages":{"windows-arm64.exe":{"bytes":bytes,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}}})).unwrap();
    let signature = secret.sign(&body);
    (secret.verifying_key(),serde_json::to_vec(&json!({"payload":STANDARD.encode(body),"signature":STANDARD.encode(signature.to_bytes())})).unwrap())
}
#[test]
fn signed_version_and_platform() {
    let (public, data) = signed("2.1.0", 3);
    let target = platform("windows", "aarch64").unwrap();
    assert_eq!(
        key(Some(&STANDARD.encode(public.as_bytes()))).unwrap(),
        public
    );
    assert!(key(None).is_err());
    assert!(key(Some("bad")).is_err());
    assert!(key(Some(&STANDARD.encode([0; 32]))).is_err());
    assert!(platform("macos", "i686").is_err());
    assert!(platform("unknown", "aarch64").is_err());
    assert!(verify(&data, &public, &target, "2.1.0").unwrap().is_none());
    assert!(verify(&data, &public, &target, "2.2.0").unwrap().is_none());
    assert!(verify(&data, &public, "windows-x64.exe", "1.0.0").is_err());
    assert!(verify(
        &data,
        &SigningKey::from_bytes(&[8; 32]).verifying_key(),
        &target,
        "1.0.0"
    )
    .is_err());
    assert!(verify(&vec![0; MAX_MANIFEST + 1], &public, &target, "1.0.0").is_err());
    for invalid in ["2.0.0-beta", "2.0.0+build", "../1.0.0"] {
        assert!(verify(&signed(invalid, 3).1, &public, &target, "1.0.0").is_err());
    }
    for size in [0, MAX_PACKAGE + 1] {
        assert!(verify(&signed("2.0.0", size).1, &public, &target, "1.0.0").is_err());
    }
}
#[test]
fn only_verified_downloads_become_visible_and_existing_files_survive() {
    let (public, data) = signed("2.1.0", 3);
    let offer = verify(&data, &public, "windows-arm64.exe", "1.0.0")
        .unwrap()
        .unwrap();
    assert_eq!(offer.filename, "OwnScreen-v2.1.0-windows-arm64.exe");
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let save = |bytes: &[u8]| -> Result<PathBuf, String> {
        let mut file = Download::new(dir)?;
        for chunk in bytes.chunks(2) {
            file.append(chunk, offer.package.bytes)?;
        }
        file.finish(dir, &offer)
    };
    for bytes in [b"abd".as_slice(), b"ab", b"abcd"] {
        assert_eq!(save(bytes).unwrap_err(), DAMAGED);
        assert_eq!(std::fs::read_dir(dir).unwrap().count(), 0);
    }
    let path = save(b"abc").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"abc");
    std::fs::write(&path, b"keep").unwrap();
    assert!(save(b"abc").is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"keep");
}
#[test]
fn node_to_rust_release() {
    let Some(path) = std::env::var_os("OWNSCREEN_TEST_SIGNED_RELEASE") else {
        return;
    };
    let dir = Path::new(&path);
    let public = key(Some(
        &std::fs::read_to_string(dir.join("test.pub")).unwrap(),
    ))
    .unwrap();
    let manifest = std::fs::read(dir.join("OwnScreen-desktop.json")).unwrap();
    let output = tempfile::tempdir().unwrap();
    for os in ["macos", "windows", "linux"] {
        for arch in ["x86_64", "aarch64"] {
            let target = platform(os, arch).unwrap();
            let offer = verify(&manifest, &public, &target, "0.0.0")
                .unwrap()
                .unwrap();
            let source = std::fs::read(dir.join(&offer.filename)).unwrap();
            let mut file = Download::new(output.path()).unwrap();
            for chunk in source.chunks(65536) {
                file.append(chunk, offer.package.bytes).unwrap();
            }
            let dest = file.finish(output.path(), &offer).unwrap();
            assert_eq!(std::fs::read(dest).unwrap(), source);
            println!("Verified {target}");
        }
    }
}

#[test]
fn fetch_manifest_then_download_with_consent_and_reject_changed_release() {
    use std::io::{BufRead, BufReader};
    let (public, manifest) = signed("2.1.0", 3);
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let worker = std::thread::spawn(move || {
        for (path, body) in [
            ("/latest/download/OwnScreen-desktop.json", manifest),
            (
                "/download/v2.1.0/OwnScreen-v2.1.0-windows-arm64.exe",
                b"abc".to_vec(),
            ),
            (
                "/latest/download/OwnScreen-desktop.json",
                vec![0; MAX_MANIFEST + 1],
            ),
        ] {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert_eq!(line, format!("GET {path} HTTP/1.1\r\n"));
            for field in reader.lines() {
                if field.unwrap().is_empty() {
                    break;
                }
            }
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )
            .unwrap();
            stream.write_all(&body).unwrap();
        }
    });
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let test = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        let target = "windows-arm64.exe";
        let dir = tempfile::tempdir().unwrap();
        let fetch = || read_release(&test, &base, &public, target, "1.0.0");
        let offer = fetch().await.unwrap().unwrap();
        let digest = offer.package.sha256.clone();
        assert!(save_release(
            &test,
            &base,
            dir.path().into(),
            Some(offer),
            "2.2.0".into(),
            digest.clone()
        )
        .await
        .unwrap_err()
        .contains("changed"));
        let offer = verify(&signed("2.1.0", 3).1, &public, target, "1.0.0").unwrap();
        let file = save_release(
            &test,
            &base,
            dir.path().into(),
            offer,
            "2.1.0".into(),
            digest,
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(file).unwrap(), b"abc");
        assert_eq!(fetch().await.unwrap_err(), INVALID);
        assert!(get(&client(2).unwrap(), base.clone()).await.is_err());
    });
    worker.join().unwrap();
}
