//! Atomic, fsync-backed file writes — the data-safety core for Toril (CLAUDE.md §3.1).
//!
//! A save must never corrupt or truncate an existing note, even on a crash or
//! power loss mid-write. We guarantee this with the standard temp-file dance:
//!
//! 1. Write the new contents to a fresh temp file **in the same directory**.
//! 2. `flush` + `fsync` the temp file so its bytes are durably on disk.
//! 3. Atomically `rename` the temp over the target (a same-filesystem rename is
//!    atomic on every OS we target).
//! 4. Best-effort `fsync` the directory so the rename itself is durable.
//!
//! Because the target is only ever touched by the atomic rename, a crash at any
//! earlier point leaves the original file completely intact.
//!
//! The swap puts a *new* file where the old one was, so whatever belonged to the
//! old one has to be carried over by hand:
//!
//! - **Symlinks** are followed, and the file they lead to is the one replaced.
//! - **Permissions, owner and group** are kept on Unix, and access lists (POSIX
//!   ACLs) on Linux. If the group cannot be kept, its permissions are not handed
//!   to a different group.
//!
//! Not kept: other extended attributes, macOS ACLs, and hard links (the other names
//! keep the old text). A file owned by someone else becomes the saver's. On
//! Windows a replaced file takes its folder's ACL; that is untested.

use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Read a UTF-8 text file. Thin wrapper kept here so all of Toril's file I/O
/// flows through one audited module.
pub fn read_to_string(path: impl AsRef<Path>) -> io::Result<String> {
    fs::read_to_string(path)
}

/// Atomically write `contents` to `path`, replacing any existing file.
///
/// On success the file holds exactly `contents`. On any error the original file
/// (if it existed) is left untouched and no partial temp file is leaked.
pub fn atomic_write(path: impl AsRef<Path>, contents: &[u8]) -> io::Result<()> {
    replace(path.as_ref(), None, contents).map(|_| ())
}

/// [`atomic_write`], but only if the file still holds exactly `expected`.
///
/// `Ok(false)` means it does not, and nothing was written. A missing file is an
/// error and is not created. The check is the last thing before the swap, which
/// leaves a very small gap: no system offers the two as one step.
pub fn write_if_unchanged(
    path: impl AsRef<Path>,
    expected: &[u8],
    contents: &[u8],
) -> io::Result<bool> {
    replace(path.as_ref(), Some(expected), contents)
}

fn replace(path: &Path, expected: Option<&[u8]>, contents: &[u8]) -> io::Result<bool> {
    let path = &resolve_target(path)?;
    let dir = parent_dir(path);

    // Phase 1: durably write the new bytes to a temp file beside the target.
    let tmp = write_temp(dir, path, contents)?;

    if let Some(expected) = expected {
        let same = fs::read(path).map(|now| now == expected);
        if !matches!(same, Ok(true)) {
            let _ = fs::remove_file(&tmp);
            return same;
        }
    }

    // Phase 2: atomically swap it into place. Clean up the temp on failure so a
    // failed save never leaves litter next to the user's note.
    if let Err(e) = commit(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }

    // Phase 3: best-effort durability of the rename itself. Directory fsync is
    // not supported everywhere (notably Windows); failure here is not fatal.
    let _ = fsync_dir(dir);
    Ok(true)
}

/// The file a write to `path` should land on: `path` itself, or where its chain
/// of symlinks ends, whether or not anything is there yet.
///
/// Not `canonicalize`, which fails on a missing target and returns `\\?\` paths
/// on Windows.
fn resolve_target(path: &Path) -> io::Result<PathBuf> {
    const MAX_LINKS: usize = 40; // what Linux allows
    let mut path = path.to_path_buf();
    for _ in 0..=MAX_LINKS {
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_symlink() => {
                // Ask the system to follow it first. In a shared folder such as
                // `/tmp`, Linux refuses a link that another user put there, and
                // reading the link ourselves would get round that.
                match fs::metadata(&path) {
                    Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                    _ => {}
                }
                path = parent_dir(&path).join(fs::read_link(&path)?);
            }
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(path),
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("too many levels of symbolic links"))
}

/// The directory that will hold both the temp file and the final target.
fn parent_dir(path: &Path) -> &Path {
    match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    }
}

/// Write `contents` to a fresh, unique temp file in `dir` and fsync it. It takes
/// on the permissions of `target`, if that exists.
/// Returns the temp path. The target is **not** touched.
fn write_temp(dir: &Path, target: &Path, contents: &[u8]) -> io::Result<PathBuf> {
    let original = match fs::metadata(target) {
        Ok(meta) => Some(meta),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let tmp = unique_temp_path(dir, target);
    let mut file = create_temp(&tmp, original.is_some())?;
    // The text goes in while only the user can read the file. Permissions come
    // after it, because writing clears setuid and setgid.
    match file
        .write_all(contents)
        .and_then(|_| file.flush())
        .and_then(|_| original.map_or(Ok(()), |o| copy_access(target, &o, &file)))
        .and_then(|_| file.sync_all())
    {
        Ok(()) => Ok(tmp),
        Err(e) => {
            drop(file);
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Create the temp file, readable only by the user when `private`.
fn create_temp(tmp: &Path, private: bool) -> io::Result<File> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(not(unix))]
    let _ = private;
    options.open(tmp)
}

/// Give `file` the owner, group, mode and (on Linux) access list of `target`,
/// whose metadata is `original`, as far as allowed.
#[cfg(unix)]
fn copy_access(target: &Path, original: &fs::Metadata, file: &File) -> io::Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt, fchown};

    let (uid, gid) = (original.uid(), original.gid());
    let mut now = file.metadata()?;
    if (now.uid(), now.gid()) != (uid, gid) {
        // Only root may give a file away, but anyone may pick among their groups.
        if fchown(file, Some(uid), Some(gid)).is_err() {
            let _ = fchown(file, None, Some(gid));
        }
        now = file.metadata()?;
    }

    let (same_owner, same_group) = (now.uid() == uid, now.gid() == gid);
    #[cfg(target_os = "linux")]
    let list_kept = acl::copy(target, file, same_group).is_ok();
    #[cfg(not(target_os = "linux"))]
    let list_kept = {
        let _ = target;
        true
    };
    let mode = allowed_mode(original.mode() & 0o7777, same_owner, same_group, list_kept);

    // Setting a list changes the mode, so look again. Some mounts give every file
    // one fixed mode and refuse any chmod; that only matters if it is too open.
    let now = file.metadata()?.mode() & 0o7777;
    if now == mode {
        return Ok(());
    }
    match file.set_permissions(fs::Permissions::from_mode(mode)) {
        Err(e) if now & !mode != 0 => Err(e),
        _ => Ok(()),
    }
}

/// POSIX access lists, which Linux keeps in an extended attribute. The standard
/// library has no call for those, and this crate takes no dependencies.
#[cfg(target_os = "linux")]
mod acl {
    use std::ffi::{CStr, CString, c_char, c_int, c_void};
    use std::fs::File;
    use std::io;
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    const NAME: &CStr = c"system.posix_acl_access";
    /// The largest value Linux allows an extended attribute to have.
    const MAX_BYTES: usize = 64 * 1024;
    const ENODATA: i32 = 61;
    const EOPNOTSUPP: i32 = 95;

    unsafe extern "C" {
        fn getxattr(
            path: *const c_char,
            name: *const c_char,
            value: *mut c_void,
            size: usize,
        ) -> isize;
        fn fsetxattr(
            fd: c_int,
            name: *const c_char,
            value: *const c_void,
            size: usize,
            flags: c_int,
        ) -> c_int;
        fn fremovexattr(fd: c_int, name: *const c_char) -> c_int;
    }

    /// Give `to` the access list of `from`, or none if `from` has none. An error
    /// means a list was lost: it could not be copied, or `same_group` is false and
    /// its entry for the group would now describe a different one.
    pub fn copy(from: &Path, to: &File, same_group: bool) -> io::Result<()> {
        let fd = to.as_raw_fd();
        // Clear the list `to` may have inherited from its folder.
        // SAFETY: `fd` is open for the length of the call and NAME ends in NUL.
        if unsafe { fremovexattr(fd, NAME.as_ptr()) } != 0 {
            none_if_absent(io::Error::last_os_error())?;
        }
        let Some(list) = read(from)? else {
            return Ok(());
        };
        if !same_group {
            return Err(io::Error::other("the group changed"));
        }
        // SAFETY: as above, and the pointer and length describe `list`.
        let done = unsafe { fsetxattr(fd, NAME.as_ptr(), list.as_ptr().cast(), list.len(), 0) };
        if done != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn read(path: &Path) -> io::Result<Option<Vec<u8>>> {
        let path = CString::new(path.as_os_str().as_bytes())?;
        let mut list = vec![0u8; MAX_BYTES];
        // SAFETY: both strings end in NUL, and the kernel writes at most
        // `list.len()` bytes into `list`.
        let n = unsafe {
            getxattr(
                path.as_ptr(),
                NAME.as_ptr(),
                list.as_mut_ptr().cast(),
                list.len(),
            )
        };
        let Ok(n) = usize::try_from(n) else {
            return none_if_absent(io::Error::last_os_error());
        };
        list.truncate(n);
        Ok(Some(list))
    }

    /// "No list here" and "no lists on this filesystem" are answers, not errors.
    fn none_if_absent(e: io::Error) -> io::Result<Option<Vec<u8>>> {
        match e.raw_os_error() {
            Some(ENODATA | EOPNOTSUPP) => Ok(None),
            _ => Err(e),
        }
    }
}

#[cfg(not(unix))]
fn copy_access(_target: &Path, _original: &fs::Metadata, _file: &File) -> io::Result<()> {
    Ok(())
}

/// The mode a saved file may have, given what could be carried over. It never
/// lets in anyone the original kept out.
#[cfg(unix)]
fn allowed_mode(mut mode: u32, same_owner: bool, same_group: bool, list_kept: bool) -> u32 {
    if !same_group {
        // The old group's members now count as everyone else, and the new group
        // has no claim to more than that.
        let other = mode & (mode >> 3) & 0o007;
        mode = (mode & 0o700) | (other << 3) | other;
    }
    if !list_kept {
        // It may have blocked someone whom "everyone else" would let in.
        mode &= !0o077;
    }
    if !same_owner {
        mode &= !0o4000; // setuid
    }
    mode
}

/// Atomically move the prepared temp file over the target.
fn commit(tmp: &Path, target: &Path) -> io::Result<()> {
    fs::rename(tmp, target)
}

/// Best-effort fsync of a directory so a completed rename survives a crash.
fn fsync_dir(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}

/// Build a collision-resistant temp filename in `dir`, derived from the target
/// name. Hidden (leading dot) so it doesn't surface in file listings.
fn unique_temp_path(dir: &Path, target: &Path) -> PathBuf {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let base = target
        .file_name()
        .map(|s| s.to_owned())
        .unwrap_or_else(|| OsString::from("toril"));

    let mut name = OsString::from(".");
    name.push(&base);
    name.push(format!(".tmp.{}.{}.{}", std::process::id(), nanos, n));
    dir.join(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A throwaway directory under the OS temp dir, removed on drop.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("fsatomic-{tag}-{nanos}"));
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
        fn path(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn writes_then_reads_back_utf8() {
        let dir = TempDir::new("rw");
        let f = dir.path("note.md");
        let content = "# Hello\n\nUnicode: café — 日本語 — 🐂\n";
        atomic_write(&f, content.as_bytes()).unwrap();
        assert_eq!(read_to_string(&f).unwrap(), content);
    }

    #[test]
    fn overwrite_fully_replaces_without_truncation_leftovers() {
        let dir = TempDir::new("overwrite");
        let f = dir.path("note.md");
        atomic_write(&f, b"a much longer original body here").unwrap();
        atomic_write(&f, b"short").unwrap();
        // If we had truncated/overwritten in place, stale tail bytes could remain.
        assert_eq!(fs::read(&f).unwrap(), b"short");
    }

    #[test]
    fn successful_save_leaves_no_temp_files() {
        let dir = TempDir::new("notemp");
        let f = dir.path("note.md");
        atomic_write(&f, b"content").unwrap();
        let leftovers: Vec<_> = fs::read_dir(&dir.0)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .filter(|n| n != "note.md")
            .collect();
        assert!(leftovers.is_empty(), "unexpected leftovers: {leftovers:?}");
    }

    /// The §3.1 GATE: a crash *between* writing the temp and the rename must
    /// leave the original file byte-for-byte intact. We simulate the crash by
    /// running phase 1 (`write_temp`) and then inspecting the target before
    /// `commit` would have run.
    #[test]
    fn interrupted_save_leaves_original_intact() {
        let dir = TempDir::new("interrupt");
        let f = dir.path("note.md");
        let original = "ORIGINAL — do not lose me\n";
        atomic_write(&f, original.as_bytes()).unwrap();

        // Phase 1 only — simulate the process dying right here.
        let tmp = write_temp(parent_dir(&f), &f, b"NEW CONTENT that never committed").unwrap();

        // The user's note is untouched: the rename never happened.
        assert_eq!(read_to_string(&f).unwrap(), original);
        // The new bytes live safely in the temp, not in the target.
        assert_eq!(fs::read(&tmp).unwrap(), b"NEW CONTENT that never committed");

        // Now let the commit happen and confirm the swap completes cleanly.
        commit(&tmp, &f).unwrap();
        assert_eq!(fs::read(&f).unwrap(), b"NEW CONTENT that never committed");
    }

    #[test]
    fn writes_into_directory_with_no_explicit_parent_component() {
        // path = just a filename; parent() is "" → must resolve to "."
        let dir = TempDir::new("cwd");
        let prev = std::env::current_dir().unwrap();
        std::env::set_current_dir(&dir.0).unwrap();
        let result = atomic_write(Path::new("bare.md"), b"x");
        std::env::set_current_dir(prev).unwrap();
        result.unwrap();
        assert_eq!(fs::read(dir.path("bare.md")).unwrap(), b"x");
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};

        fn mode(p: &Path) -> u32 {
            fs::metadata(p).unwrap().permissions().mode() & 0o7777
        }

        fn set_mode(p: &Path, mode: u32) {
            fs::set_permissions(p, fs::Permissions::from_mode(mode)).unwrap();
        }

        fn is_link(p: &Path) -> bool {
            fs::symlink_metadata(p).unwrap().is_symlink()
        }

        fn names(dir: &Path) -> Vec<OsString> {
            let mut names: Vec<_> = fs::read_dir(dir)
                .unwrap()
                .map(|e| e.unwrap().file_name())
                .collect();
            names.sort();
            names
        }

        #[test]
        fn keeps_private_and_executable_modes() {
            let dir = TempDir::new("modes");
            let f = dir.path("note.md");
            for m in [0o600, 0o755, 0o640, 0o444, 0o4755] {
                let _ = fs::remove_file(&f);
                fs::write(&f, b"old").unwrap();
                set_mode(&f, m);
                atomic_write(&f, b"new").unwrap();
                assert_eq!(mode(&f), m, "{m:o}");
                assert_eq!(fs::read(&f).unwrap(), b"new");
            }
        }

        #[test]
        fn temp_file_carries_the_original_mode_before_the_swap() {
            let dir = TempDir::new("tempmode");
            let f = dir.path("note.md");
            fs::write(&f, b"old").unwrap();
            set_mode(&f, 0o600);
            let tmp = write_temp(&dir.0, &f, b"new").unwrap();
            assert_eq!(mode(&tmp), 0o600);
        }

        #[test]
        fn a_new_file_gets_the_usual_default_mode() {
            let dir = TempDir::new("newmode");
            fs::write(dir.path("plain"), b"x").unwrap();
            atomic_write(dir.path("note.md"), b"x").unwrap();
            assert_eq!(mode(&dir.path("note.md")), mode(&dir.path("plain")));
        }

        #[test]
        fn keeps_a_group_the_user_belongs_to() {
            let dir = TempDir::new("group");
            let f = dir.path("note.md");
            fs::write(&f, b"old").unwrap();
            let own = fs::metadata(&f).unwrap().gid();
            // Needs a second group to hand the file to. `id -G` lists ours.
            let ids = std::process::Command::new("id").arg("-G").output().unwrap();
            let ids = String::from_utf8(ids.stdout).unwrap();
            let Some(other) = ids
                .split_whitespace()
                .filter_map(|g| g.parse::<u32>().ok())
                .find(|g| *g != own && std::os::unix::fs::chown(&f, None, Some(*g)).is_ok())
            else {
                // Not `cannot_run`: a CI user may well have a single group.
                eprintln!("skipped: this user has only one usable group");
                return;
            };
            set_mode(&f, 0o640);
            atomic_write(&f, b"new").unwrap();
            assert_eq!(fs::metadata(&f).unwrap().gid(), other);
            assert_eq!(mode(&f), 0o640);
        }

        #[test]
        fn losing_the_group_never_widens_access() {
            let lost = |mode| allowed_mode(mode, true, false, true);
            assert_eq!(lost(0o640), 0o600);
            assert_eq!(lost(0o664), 0o644);
            assert_eq!(lost(0o6755), 0o755);
            // The group was shut out, and its members are now "everyone else".
            assert_eq!(lost(0o604), 0o600);
        }

        #[test]
        fn losing_the_access_list_leaves_only_the_owner() {
            // The list may have blocked someone whom "everyone else" lets in.
            assert_eq!(allowed_mode(0o664, true, true, false), 0o600);
            assert_eq!(allowed_mode(0o664, true, false, false), 0o600);
        }

        #[test]
        fn losing_the_owner_drops_setuid_only() {
            assert_eq!(allowed_mode(0o6755, false, true, true), 0o2755);
            assert_eq!(allowed_mode(0o6755, true, true, true), 0o6755);
        }

        #[test]
        fn the_temp_file_starts_private() {
            let dir = TempDir::new("private");
            let tmp = dir.path("tmp");
            drop(create_temp(&tmp, true).unwrap());
            assert_eq!(mode(&tmp), 0o600);
        }

        /// A file of ours that is saved as if its group were one we cannot set.
        #[test]
        fn a_group_that_cannot_be_kept_is_noticed() {
            let roots = fs::metadata("/").unwrap();
            let dir = TempDir::new("lostgroup");
            let f = dir.path("note.md");
            let file = create_temp(&f, true).unwrap();
            if std::os::unix::fs::fchown(&file, None, Some(roots.gid())).is_ok() {
                return cannot_run("this user may use the group of `/`");
            }
            // `/` is 0755 or 0555: everyone may read, but its list is not ours.
            copy_access(&f, &roots, &file).unwrap();
            let want = allowed_mode(roots.mode() & 0o7777, false, false, true);
            assert_eq!(mode(&f), want);

            #[cfg(target_os = "linux")]
            if setfacl(&["-m", "u:12345:---,o::r--"], &f) {
                let listed = dir.path("listed.md");
                let file = create_temp(&listed, true).unwrap();
                copy_access(&f, &roots, &file).unwrap();
                assert_eq!(mode(&listed) & 0o077, 0);
            }
        }

        /// Skip quietly on a developer's machine, but never in CI, where a test
        /// that did not run would read as one that passed.
        fn cannot_run(why: &str) {
            assert!(std::env::var_os("CI").is_none(), "cannot run in CI: {why}");
            eprintln!("skipped: {why}");
        }

        /// Run `setfacl`, or say why the test cannot run here.
        #[cfg(target_os = "linux")]
        fn setfacl(args: &[&str], path: &Path) -> bool {
            let ran = std::process::Command::new("setfacl")
                .args(args)
                .arg(path)
                .output()
                .is_ok_and(|o| o.status.success());
            if !ran {
                cannot_run("no setfacl, or no ACLs on this filesystem");
            }
            ran
        }

        #[cfg(target_os = "linux")]
        fn getfacl(path: &Path) -> String {
            let out = std::process::Command::new("getfacl")
                .args(["-cnp"])
                .arg(path)
                .output()
                .unwrap();
            String::from_utf8(out.stdout).unwrap()
        }

        #[cfg(target_os = "linux")]
        #[test]
        fn keeps_an_access_list() {
            // With a list, the mode's group bits are its ceiling, not the group's
            // own access. Copying only the mode would let the group in here.
            let dir = TempDir::new("acl");
            let f = dir.path("note.md");
            fs::write(&f, b"old").unwrap();
            if !setfacl(&["-m", "u:12345:rw,g::---,o::---"], &f) {
                return;
            }
            let before = getfacl(&f);
            assert!(before.contains("user:12345:rw-") && before.contains("group::---"));
            atomic_write(&f, b"new").unwrap();
            assert_eq!(getfacl(&f), before);
        }

        #[cfg(target_os = "linux")]
        #[test]
        fn does_not_pick_up_the_folders_access_list() {
            let dir = TempDir::new("defacl");
            let f = dir.path("note.md");
            fs::write(&f, b"old").unwrap();
            set_mode(&f, 0o640);
            if !setfacl(&["-d", "-m", "u:12345:rw"], &dir.0) {
                return;
            }
            let before = getfacl(&f);
            atomic_write(&f, b"new").unwrap();
            assert_eq!(getfacl(&f), before);
        }

        #[test]
        fn writes_through_a_symlink() {
            let (a, b) = (TempDir::new("link-a"), TempDir::new("link-b"));
            let (link, target) = (a.path("note.md"), b.path("real.md"));
            fs::write(&target, b"old").unwrap();
            let up = Path::new("..").join(b.0.file_name().unwrap());
            symlink(up.join("real.md"), &link).unwrap();
            atomic_write(&link, b"new").unwrap();
            assert!(is_link(&link));
            assert_eq!(fs::read(&target).unwrap(), b"new");
            assert_eq!(names(&a.0), ["note.md"]);
            assert_eq!(names(&b.0), ["real.md"]);
        }

        #[test]
        fn writes_through_a_chain_of_links() {
            let dir = TempDir::new("chain");
            fs::write(dir.path("file"), b"old").unwrap();
            symlink("file", dir.path("b")).unwrap();
            symlink("b", dir.path("a")).unwrap();
            atomic_write(dir.path("a"), b"new").unwrap();
            assert!(is_link(&dir.path("a")) && is_link(&dir.path("b")));
            assert_eq!(fs::read(dir.path("file")).unwrap(), b"new");
        }

        #[test]
        fn recreates_the_missing_target_of_a_link() {
            let dir = TempDir::new("dangling");
            symlink("gone.md", dir.path("note.md")).unwrap();
            atomic_write(dir.path("note.md"), b"new").unwrap();
            assert!(is_link(&dir.path("note.md")));
            assert_eq!(fs::read(dir.path("gone.md")).unwrap(), b"new");
        }

        #[test]
        fn refuses_a_link_loop() {
            let dir = TempDir::new("loop");
            symlink("b", dir.path("a")).unwrap();
            symlink("a", dir.path("b")).unwrap();
            assert!(atomic_write(dir.path("a"), b"new").is_err());
            assert!(is_link(&dir.path("a")) && is_link(&dir.path("b")));
            assert_eq!(names(&dir.0), ["a", "b"]);
        }
    }

    #[test]
    fn write_if_unchanged_writes_only_over_what_was_expected() {
        let dir = TempDir::new("cas");
        let note = dir.path("n.md");
        fs::write(&note, "old\r\n").unwrap();
        assert!(!write_if_unchanged(&note, b"old\n", b"new").unwrap());
        assert_eq!(fs::read(&note).unwrap(), b"old\r\n");
        assert!(write_if_unchanged(&note, b"old\r\n", b"new").unwrap());
        assert_eq!(fs::read(&note).unwrap(), b"new");
        assert_eq!(
            fs::read_dir(&dir.0).unwrap().count(),
            1,
            "no temp file left"
        );
    }

    #[test]
    fn write_if_unchanged_does_not_create_a_missing_file() {
        let dir = TempDir::new("cas-missing");
        let note = dir.path("n.md");
        let err = write_if_unchanged(&note, b"", b"new").unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::NotFound);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn write_if_unchanged_keeps_a_private_file_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("cas-mode");
        let note = dir.path("n.md");
        fs::write(&note, "old").unwrap();
        fs::set_permissions(&note, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(write_if_unchanged(&note, b"old", b"new").unwrap());
        assert_eq!(
            fs::metadata(&note).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}
