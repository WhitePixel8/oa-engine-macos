# O.A. Engine for macOS

This private repository builds the Apple Silicon client. The first snapshot is based on 1.0.11 (109.23). The original SSD project remains the upstream source.

## Build a DMG

Push to main or macos, or choose Actions → macOS ARM64 → Run workflow. The job runs tests, packages the application and checks the mounted image. Download the DMG and SHA-256 file from the run within seven days.

The application uses ad hoc Apple code signing. The build does not publish a release, sign with a Developer ID or notarize the app. Verify the downloaded digest before signing the exact DMG for in-app updates on Windows. Keep the release key off GitHub. Write release notes in English.

## Source boundaries

Include only the desktop client, its tests and the five tracked runtime assets in Git LFS. Keep server modules, owner settings, private genre models, account data, personal audio and signing material outside the repository. Do not import the full SSD project or its history.
