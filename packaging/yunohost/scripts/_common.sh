#!/bin/bash

# Node 22.13 or newer: the service uses node:sqlite.
nodejs_version=22

# Builds the web app and installs what the service needs (not the desktop app's Electron).
build_whiff() {
    pushd "$install_dir/app"
        export ELECTRON_SKIP_BINARY_DOWNLOAD=1
        ynh_hide_warnings ynh_exec_as_app "$ynh_node_load_PATH" npm ci --workspace @rl/server --workspace @rl/web --include-workspace-root
        ynh_hide_warnings ynh_exec_as_app "$ynh_node_load_PATH" npm run build
    popd
}
