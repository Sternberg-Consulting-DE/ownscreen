// Global npm installs expose .cmd launchers on Windows. Resolve only the
// known entry points and pass arguments directly without invoking cmd.exe.
use super::*;

pub(super) fn npm_tool(name: &str, paths: &[PathBuf]) -> Option<Command> {
    let package = match name {
        "codex" => "@openai/codex",
        "claude" => "@anthropic-ai/claude-code",
        _ => return None,
    };
    let launcher = format!("{name}.cmd");
    for dir in paths.iter().filter(|dir| dir.is_absolute()) {
        if !dir.join(&launcher).is_file() {
            continue;
        }
        let root = dir.join("node_modules").join(package);
        if name == "claude" {
            let native = root.join("bin/claude.exe");
            if native.is_file() {
                return Some(Command::new(native));
            }
        }
        let script = root.join(if name == "codex" {
            "bin/codex.js"
        } else {
            "cli.js"
        });
        if !script.is_file() {
            continue;
        }
        let node = std::iter::once(dir)
            .chain(paths.iter().filter(|path| path.is_absolute()))
            .map(|path| path.join("node.exe"))
            .find(|path| path.is_file())?;
        let mut command = Command::new(node);
        command.arg(script);
        return Some(command);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path};

    fn fixture(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"fixture").unwrap();
        path
    }

    #[test]
    fn global_codex_uses_node_and_never_executes_the_shim() {
        let tmp = tempfile::tempdir().unwrap();
        let npm = tmp.path().join("npm with spaces & punctuation");
        let tools = tmp.path().join("tools");
        let paths = [tools.clone(), npm.clone()];
        fixture(&npm, "codex.cmd");
        assert!(npm_tool("codex", &paths).is_none());
        let js = fixture(&npm, "node_modules/@openai/codex/bin/codex.js");
        assert!(npm_tool("codex", &paths).is_none());
        let node = fixture(&tools, "node.exe");
        let cmd = npm_tool("codex", &paths).unwrap();
        assert_eq!(cmd.as_std().get_program(), node.as_os_str());
        assert_eq!(
            cmd.as_std().get_args().collect::<Vec<_>>(),
            [js.as_os_str()]
        );
        let adjacent = fixture(&npm, "node.exe");
        let cmd = npm_tool("codex", &paths).unwrap();
        assert_eq!(cmd.as_std().get_program(), adjacent.as_os_str());
    }

    #[test]
    fn claude_native_precedes_legacy_node_and_requires_the_matching_launcher() {
        let tmp = tempfile::tempdir().unwrap();
        let npm = tmp.path();
        let paths = [npm.to_owned()];
        let node = fixture(npm, "node.exe");
        let js = fixture(npm, "node_modules/@anthropic-ai/claude-code/cli.js");
        assert!(npm_tool("claude", &paths).is_none());
        fixture(npm, "claude.cmd");
        let cmd = npm_tool("claude", &paths).unwrap();
        assert_eq!(cmd.as_std().get_program(), node.as_os_str());
        assert_eq!(
            cmd.as_std().get_args().collect::<Vec<_>>(),
            [js.as_os_str()]
        );
        let exe = fixture(npm, "node_modules/@anthropic-ai/claude-code/bin/claude.exe");
        let cmd = npm_tool("claude", &paths).unwrap();
        assert_eq!(cmd.as_std().get_program(), exe.as_os_str());
        assert_eq!(cmd.as_std().get_args().count(), 0);
        assert!(npm_tool("ffmpeg", &paths).is_none());
    }
}
