# Aquamarine app

One Flutter codebase for the Linux desktop and Android apps. It talks to the
Rails server over `/api/v1` with a device token.

```bash
flutter pub get
flutter run -d linux            # or -d <android device id>
flutter build linux             # build/linux/x64/release/bundle/aquamarine
flutter build apk               # build/app/outputs/flutter-apk/app-release.apk
flutter test
```

Linux needs clang, CMake, ninja and GTK 3 headers. Android needs JDK 17 or
newer and SDK platform 36.

The app keeps a snapshot of the workspace on disk and patches it from
`GET /api/v1/changes` every 30 seconds while open, so a device that was
offline catches up from where it stopped.
