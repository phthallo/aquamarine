import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'screens/home.dart';
import 'screens/profile.dart';
import 'screens/setup.dart';
import 'screens/sign_in.dart';
import 'screens/workspaces.dart';
import 'store.dart';
import 'theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final store = await Store.load();
  store.pendingShare = await _sharedText();
  store.pendingNote = await _openedNote();
  runApp(AquamarineApp(store: store));
}

const _share = MethodChannel('app.aquamarine/share');

/// Text shared to the Android app from another app.
Future<String?> _sharedText() async {
  try {
    return await _share.invokeMethod<String>('sharedText');
  } on MissingPluginException {
    return null;
  }
}

/// A .md file the Android app was asked to open.
Future<({String name, String text})?> _openedNote() async {
  try {
    final note = await _share.invokeMapMethod<String, String>('openedNote');
    if (note == null) return null;
    return (name: note['name'] ?? 'Note', text: note['text'] ?? '');
  } on MissingPluginException {
    return null;
  }
}

class AquamarineApp extends StatelessWidget {
  const AquamarineApp({super.key, required this.store});
  final Store store;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final accent = store.pref('accent', 'blue');
        final font = store.pref('font', 'sans');
        final density = store.pref('density', 'comfortable');
        // The scope sits above the navigator so sheets and dialogs can read it.
        return StoreScope(
          store: store,
          child: MaterialApp(
            title: 'Aquamarine',
            debugShowCheckedModeBanner: false,
            themeMode: themeMode(store.pref('theme', 'system')),
            theme: buildTheme(brightness: Brightness.light, accent: accent, font: font, density: density),
            darkTheme: buildTheme(brightness: Brightness.dark, accent: accent, font: font, density: density),
            home: const _Root(),
          ),
        );
      },
    );
  }
}

class _Root extends StatelessWidget {
  const _Root();

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    if (!store.connected) return const SetupScreen();
    if (!store.signedIn) return const SignInScreen();
    if (store.needsProfile) return const ProfileScreen();
    if (!store.hasWorkspace) return const WorkspacesScreen();
    return const HomeScreen();
  }
}

class StoreScope extends InheritedNotifier<Store> {
  const StoreScope({super.key, required Store store, required super.child}) : super(notifier: store);

  static Store of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<StoreScope>()!.notifier!;
}
