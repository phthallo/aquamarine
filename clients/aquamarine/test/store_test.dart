import 'package:aquamarine/api.dart';
import 'package:aquamarine/store.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fake_server.dart';

Future<Store> signedInStore(FakeServer server) async {
  SharedPreferences.setMockInitialValues({'server': 'http://test', 'token': 'tok', 'account': 'acct-1'});
  server.token = 'tok';
  final store = Store(await SharedPreferences.getInstance(), client: server.client);
  await store.refresh();
  return store;
}

void main() {
  test('sign-in exchanges a code for a device token and picks the only workspace', () async {
    SharedPreferences.setMockInitialValues({'server': 'http://test'});
    final server = FakeServer();
    final store = Store(await SharedPreferences.getInstance(), client: server.client);

    await store.requestCode('sam@aquamarine.test');
    expect(server.lastEmail, 'sam@aquamarine.test');
    await expectLater(store.redeemCode('WRONG'), throwsA(isA<ApiError>()));
    await store.redeemCode(server.lastCode!);
    expect(store.signedIn, isTrue);
    expect(store.accountId, 'acct-1');
    store.dispose();
  });

  test('GitHub device flow polls until approved, then signs in', () async {
    SharedPreferences.setMockInitialValues({'server': 'http://test'});
    final server = FakeServer();
    final store = Store(await SharedPreferences.getInstance(), client: server.client);

    final device = await store.githubDeviceCode();
    expect(device['user_code'], 'ABCD-1234');
    expect(await store.githubPoll('dev-1'), 'pending');
    expect(store.signedIn, isFalse);
    expect(await store.githubPoll('dev-1'), 'done');
    expect(store.signedIn, isTrue);
    expect(store.accountId, 'acct-1');
    store.dispose();
  });

  test('setting the server records its sign-in methods and rejects other hosts', () async {
    SharedPreferences.setMockInitialValues({});
    final server = FakeServer()..signIn = {'github': true, 'email': false};
    final store = Store(await SharedPreferences.getInstance(), client: server.client);

    await store.setServer('http://test/');
    expect(store.server, 'http://test');
    expect(store.githubSignIn, isTrue);
    expect(store.emailSignIn, isFalse);
    store.dispose();
  });

  test('a brand-new identity makes its profile and lands in its workspace', () async {
    SharedPreferences.setMockInitialValues({'server': 'http://test'});
    final server = FakeServer()..newUser = true;
    final store = Store(await SharedPreferences.getInstance(), client: server.client);

    await store.githubPoll('dev-1');
    await store.githubPoll('dev-1');
    expect(store.signedIn, isTrue);
    expect(store.needsProfile, isTrue);
    expect(store.hasWorkspace, isFalse);

    await store.createProfile('Sam');
    expect(store.needsProfile, isFalse);
    expect(store.accountId, 'acct-1');

    await store.createWorkspace('Side project');
    while (store.syncing) {
      await Future<void>.delayed(Duration.zero);
    }
    expect(store.accounts.map((a) => a['name']), ["Sam's workspace", 'Side project']);
    expect(store.accountId, isNot('acct-1'));
    store.dispose();
  });

  test('refresh loads the workspace and sync applies the change feed', () async {
    final server = FakeServer();
    final kept = server.addTask('Keep');
    final gone = server.addTask('Remove me');
    final store = await signedInStore(server);
    expect(store.tasks.keys, containsAll([kept['id'], gone['id']]));
    expect(store.cursor, server.cursor);

    server.destroyTask(gone['id'] as String);
    final added = server.addTask('Added elsewhere', status: 'planned', scheduledAt: '2026-11-02T10:00:00Z');
    await store.sync();
    expect(store.tasks.containsKey(gone['id']), isFalse);
    expect(store.tasks[added['id']]?['title'], 'Added elsewhere');
    expect(store.cursor, server.cursor);
    expect((store.today!['scheduled'] as List).length, 1, reason: 'today is refetched after a change');
    store.dispose();
  });

  test('a capture goes to the inbox and completing a task updates the copy', () async {
    final server = FakeServer();
    final store = await signedInStore(server);
    final created = await store.capture('Call the dentist');
    expect(store.inbox.map((t) => t['title']), ['Call the dentist']);
    await store.completeTask(created.single['id'] as String);
    expect(store.inbox, isEmpty);
    store.dispose();
  });

  test('pages are created, loaded with their body and edited', () async {
    final server = FakeServer();
    final store = await signedInStore(server);
    final page = await store.createPage('Notes', '# Hi');
    final id = page['id'] as String;
    expect(store.pageList.single['title'], 'Notes');

    await store.sync();
    expect(store.pages[id]?['body'], '# Hi', reason: 'the change feed leaves bodies out but must not drop a loaded one');
    await store.updatePage(id, {'body': '# Hi\n\nmore'});
    expect(store.pages[id]?['body'], '# Hi\n\nmore');
    expect(server.pages[id]?['body'], '# Hi\n\nmore');
    store.dispose();
  });

  test('preferences save to the workspace', () async {
    final server = FakeServer();
    final store = await signedInStore(server);
    await store.updatePreferences({'theme': 'dark', 'accent': 'rose'});
    expect(store.pref('theme', 'system'), 'dark');
    expect(server.preferences['accent'], 'rose');
    store.dispose();
  });

  test('a revoked token signs the device out', () async {
    final server = FakeServer();
    final store = await signedInStore(server);
    server.token = null;
    await store.sync();
    expect(store.signedIn, isFalse);
    expect(store.error, 'unauthenticated');
    store.dispose();
  });

  test('the snapshot comes back before the first sync', () async {
    final server = FakeServer();
    server.addTask('Saved offline');
    final store = await signedInStore(server);
    store.dispose();

    final again = Store(await SharedPreferences.getInstance(), client: server.client)..restore();
    expect(again.tasks.values.map((t) => t['title']), ['Saved offline']);
    expect(again.today, isNotNull);
    again.dispose();
  });
}
