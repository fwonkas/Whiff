#!/bin/bash

# Node 22.13 or newer: the service uses node:sqlite.
nodejs_version=22

# Checks the optional storage folder and makes the subfolders the service writes to.
# It must already exist: if it's a mount point that isn't mounted right now, making it would
# quietly fill the system disk instead.
prepare_storage_dir() {
    [ -n "${storage_dir:-}" ] || return 0
    case "$storage_dir" in
        /*) ;;
        *) ynh_die "The storage folder must be an absolute path." ;;
    esac
    case "$storage_dir" in
        *..*) ynh_die "The storage folder can't contain '..'." ;;
    esac
    [ -d "$storage_dir" ] || ynh_die "The storage folder $storage_dir doesn't exist (is the disk mounted?). Create or mount it first."
    mkdir -p "$storage_dir/recordings" "$storage_dir/replays"
    chown "$app:$app" "$storage_dir/recordings" "$storage_dir/replays"
}

# Builds the web app and installs what the service needs (not the desktop app's Electron).
build_whiff() {
    pushd "$install_dir/app"
        export ELECTRON_SKIP_BINARY_DOWNLOAD=1
        ynh_hide_warnings ynh_exec_as_app "$ynh_node_load_PATH" npm ci --workspace @rl/server --workspace @rl/web --include-workspace-root
        ynh_hide_warnings ynh_exec_as_app "$ynh_node_load_PATH" npm run build
    popd
}
