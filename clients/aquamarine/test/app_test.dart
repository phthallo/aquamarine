import 'package:aquamarine/main.dart';
import 'package:aquamarine/store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fake_server.dart';

void main() {
  testWidgets('first run: server, email, code, then today', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final server = FakeServer();
    server.addTask('Write the notes', status: 'planned', scheduledAt: '2026-11-02T10:00:00Z', minutes: 45);
    final store = Store(await SharedPreferences.getInstance(), client: server.client);
    await tester.pumpWidget(AquamarineApp(store: store));

    expect(find.text('Server'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'http://test');
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    expect(find.text('Sign in'), findsOneWidget);
    await tester.tap(find.text('Email me a code instead'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'sam@aquamarine.test');
    await tester.tap(find.text('Email me a code'));
    await tester.pumpAndSettle();

    expect(find.text('Check your email'), findsOneWidget);
    await tester.enterText(find.byType(TextField), server.lastCode!);
    await tester.tap(find.widgetWithText(FilledButton, 'Sign in'));
    await tester.pumpAndSettle();

    expect(find.text('Today'), findsWidgets);
    expect(find.text('Write the notes'), findsWidgets);
    expect(find.textContaining('45 min'), findsWidgets);
    store.dispose();
  });

  testWidgets('GitHub sign-in shows the device code and signs in once approved', (tester) async {
    SharedPreferences.setMockInitialValues({'server': 'http://test'});
    final server = FakeServer();
    final store = Store(await SharedPreferences.getInstance(), client: server.client);
    await tester.pumpWidget(AquamarineApp(store: store));

    await tester.tap(find.text('Sign in with GitHub'));
    // The progress ring never settles, so step frames by hand.
    await tester.pump();
    await tester.pump();
    expect(find.text('ABCD-1234'), findsOneWidget);
    expect(find.textContaining('github.com/login/device'), findsOneWidget);
    expect(store.signedIn, isFalse);

    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(store.signedIn, isTrue);
    expect(find.text('Today'), findsWidgets);
    store.dispose();
  });

  testWidgets('capture adds to the inbox and the badge', (tester) async {
    SharedPreferences.setMockInitialValues({'server': 'http://test', 'token': 'tok', 'account': 'acct-1'});
    final server = FakeServer()..token = 'tok';
    final store = Store(await SharedPreferences.getInstance(), client: server.client)..start();
    await tester.pumpWidget(AquamarineApp(store: store));
    await tester.pumpAndSettle();

    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Call the dentist');
    await tester.tap(find.text('Add to inbox'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Inbox'));
    await tester.pumpAndSettle();
    expect(find.text('Call the dentist'), findsOneWidget);
    expect(find.text('1'), findsOneWidget, reason: 'the inbox badge shows the count');
    store.dispose();
  });

  testWidgets('a page is created, shown and edited', (tester) async {
    SharedPreferences.setMockInitialValues({'server': 'http://test', 'token': 'tok', 'account': 'acct-1'});
    final server = FakeServer()..token = 'tok';
    final store = Store(await SharedPreferences.getInstance(), client: server.client)..start();
    await tester.pumpWidget(AquamarineApp(store: store));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Pages'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('New page'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).first, 'Packing list');
    await tester.enterText(find.byType(TextField).last, '- [ ] Charger');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();

    expect(find.text('Packing list'), findsOneWidget, reason: 'the new page opens');
    expect(find.text('Charger'), findsOneWidget);
    await tester.tap(find.byTooltip('Edit'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, '- [ ] Charger\n- [ ] Passport');
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();

    expect(find.text('Passport'), findsOneWidget);
    expect(server.pages.values.single['body'], '- [ ] Charger\n- [ ] Passport');
    store.dispose();
  });

  testWidgets('the theme follows the workspace accent', (tester) async {
    SharedPreferences.setMockInitialValues({'server': 'http://test', 'token': 'tok', 'account': 'acct-1'});
    final server = FakeServer()..token = 'tok';
    server.preferences['accent'] = 'rose';
    server.preferences['theme'] = 'dark';
    final store = Store(await SharedPreferences.getInstance(), client: server.client)..start();
    await tester.pumpWidget(AquamarineApp(store: store));
    await tester.pumpAndSettle();

    final app = tester.widget<MaterialApp>(find.byType(MaterialApp));
    expect(app.themeMode, ThemeMode.dark);
    expect(app.darkTheme!.colorScheme.primary, isNot(app.theme!.colorScheme.primary));
    expect(app.theme!.colorScheme.primary, const Color(0xFFBF3A5A));
    store.dispose();
  });
}
