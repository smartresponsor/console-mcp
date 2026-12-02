#!/usr/bin/python3
"""Preserve the historical confinement counterexample in a private fixture only."""
import hashlib
import os
import pathlib
import stat
import tempfile
import uuid
from unittest.mock import patch

O_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


def main():
    with tempfile.TemporaryDirectory(prefix="safe-replace-race-", dir="/tmp") as temp:
        root = pathlib.Path(temp)
        workspace = root / "workspace"
        workspace.mkdir(mode=0o700)
        target = workspace / "file.txt"
        target.write_text("before")
        moved = root / "relocated"

        # Intentionally vulnerable historical algorithm, confined to test-owned
        # temporary inputs; not a reusable API or a stdin-driven operator.
        def replace_fixture(request, fixture_workspace=workspace):
            if request["workspace"] != str(fixture_workspace) or not pathlib.Path(request["path"]).is_relative_to(fixture_workspace):
                raise ValueError("fixture scope only")
            target = request["path"]
            workspace = request["workspace"]
            if not isinstance(workspace, str) or not workspace.startswith("/") or chr(0) in workspace:
                raise ValueError("absolute workspace required")
            if not isinstance(target, str) or not target.startswith("/") or chr(0) in target:
                raise ValueError("absolute target required")
            if not (target.startswith(workspace.rstrip("/") + "/")):
                raise ValueError("target outside workspace")
            workspace_parts = workspace.split("/")[1:]
            relative = target[len(workspace.rstrip("/")) + 1:]
            parts = relative.split("/")
            if not workspace_parts or any(p in ("", ".", "..") for p in workspace_parts) or not parts or any(p in ("", ".", "..") for p in parts):
                raise ValueError("noncanonical workspace/target")
            before = request["before_sha256"]
            updated = request["updated"]
            if not isinstance(before, str) or len(before) != 64 or not isinstance(updated, str):
                raise ValueError("invalid content")
            fd = os.open("/", O_DIR)
            temp = None
            chain = []
            try:
                for part in workspace_parts + parts[:-1]:
                    next_fd = os.open(part, O_DIR, dir_fd=fd)
                    chain.append((part, os.dup(fd), os.fstat(next_fd)))
                    os.close(fd)
                    fd = next_fd
                name = parts[-1]
                original_fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, dir_fd=fd)
                try:
                    st = os.fstat(original_fd)
                    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                        raise ValueError("regular single-link file required")
                    with os.fdopen(os.dup(original_fd), "rb") as stream:
                        original = stream.read(16 * 1024 * 1024 + 1)
                    if len(original) > 16 * 1024 * 1024 or hashlib.sha256(original).hexdigest() != before:
                        raise ValueError("file content changed")
                    current = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if (current.st_dev, current.st_ino, current.st_size, current.st_mtime_ns) != (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns):
                        raise ValueError("file identity changed")
                    temp = ".console-write-" + uuid.uuid4().hex
                    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
                    out_fd = os.open(temp, flags, stat.S_IMODE(st.st_mode), dir_fd=fd)
                    try:
                        data = updated.encode("utf-8")
                        with os.fdopen(out_fd, "wb", closefd=False) as out:
                            out.write(data)
                            out.flush()
                            os.fsync(out_fd)
                        os.fchmod(out_fd, stat.S_IMODE(st.st_mode))
                    finally:
                        os.close(out_fd)
                    current = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if (current.st_dev, current.st_ino, current.st_size, current.st_mtime_ns) != (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns):
                        raise ValueError("file changed before commit")
                    for component, parent_fd, expected in chain:
                        observed = os.stat(component, dir_fd=parent_fd, follow_symlinks=False)
                        if (observed.st_dev, observed.st_ino) != (expected.st_dev, expected.st_ino) or not stat.S_ISDIR(observed.st_mode):
                            raise ValueError("workspace directory chain changed before commit")
                    os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
                    temp = None
                    os.fsync(fd)
                    return {"ok": True, "after_sha256": hashlib.sha256(data).hexdigest()}
                finally:
                    os.close(original_fd)
            finally:
                if temp is not None:
                    try:
                        os.unlink(temp, dir_fd=fd)
                    except FileNotFoundError:
                        pass
                os.close(fd)
                for _, parent_fd, _ in chain:
                    os.close(parent_fd)

        def run(file, before, after):
            return replace_fixture(dict(workspace=str(workspace),path=str(file),
                before_sha256=hashlib.sha256(before.encode()).hexdigest(),updated=after))

        def deny(file,before,after):
            try:run(file,before,after)
            except (ValueError,OSError):return
            raise AssertionError("unexpected fixture write")

        assert run(target,"before","Привіт 🌍")["ok"]
        assert target.read_text()=="Привіт 🌍"
        deny(target,"before","bad")
        outside=root/"outside.txt";outside.write_text("protected")
        alias=workspace/"alias";alias.symlink_to(outside)
        deny(alias,"protected","bad")
        assert outside.read_text()=="protected"
        hardlink=workspace/"hardlink";os.link(target,hardlink)
        deny(target,"Привіт 🌍","bad");hardlink.unlink()
        assert target.read_text()=="Привіт 🌍"
        print("HISTORICAL_FIXTURE_INTEGRITY_PASS")

        actual_replace=os.replace
        def adversarial_replace(src,dst,*,src_dir_fd=None,dst_dir_fd=None):
            os.rename(workspace,moved)
            return actual_replace(src,dst,src_dir_fd=src_dir_fd,dst_dir_fd=dst_dir_fd)
        with patch.object(os,"replace",side_effect=adversarial_replace):
            result=run(target,"Привіт 🌍","after")
        assert result["ok"] and (moved/"file.txt").read_text()=="after"
        assert not workspace.exists()
        print("RACE_CONFIRMED: historical fixture remains vulnerable; runtime operator is retired")


if __name__=="__main__":
    main()
