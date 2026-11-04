import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';

typedef Json = Map<String, dynamic>;

/// One store for the whole app: connection, the signed-in user, the
/// workspace's records, and the change-feed sync that keeps them current.
///
/// Records are fetched whole on sign-in and then patched from
/// GET /changes?since=cursor. The last snapshot is kept on disk so the app
/// opens with data before the first sync, and offline.
class Store extends ChangeNotifier {
  Store(this._prefs, {http.Client? client}) : _client = client; // ignore: prefer_initializing_formals

  final SharedPreferences _prefs;
  final http.Client? _client;
  Api? _api;
  Timer? _timer;

  String? get server => _prefs.getString('server');
  String? get token => _prefs.getString('token');
  String? get accountId => _prefs.getString('account');
  int get cursor => _prefs.getInt('cursor') ?? 0;

  bool get connected => server != null;
  bool get signedIn => token != null;
  bool get hasWorkspace => accountId != null;

  /// Signed in, but the identity has no name or workspace yet.
  bool get needsProfile => _prefs.getBool('needs_profile') ?? false;

  /// Sign-in methods the server offers, learned when the server was set.
  /// Unknown for installs that saved a server before the probe existed.
  bool get signInKnown => _prefs.containsKey('signin_github');
  bool get githubSignIn => _prefs.getBool('signin_github') ?? false;
  bool get emailSignIn => _prefs.getBool('signin_email') ?? false;

  Json? me;
  Json? today;
  final Map<String, Json> tasks = {};
  final Map<String, Json> projects = {};
  final Map<String, Json> pages = {};
  final Map<String, Json> routines = {};
  List<Json> accounts = [];
  String? error;
  bool syncing = false;
  DateTime? syncedAt;
  String? pendingShare;

  /// A Markdown file opened from another app: its name and contents.
  ({String name, String text})? pendingNote;

  Json get preferences => (me?['account']?['preferences'] as Json?) ?? const {};
  String pref(String key, String fallback) => (preferences[key] ?? fallback).toString();
  String get timeFormat => pref('time_format', '24h');
  String get workspaceName => (me?['account']?['name'] ?? '') as String;
  String get userName => (me?['user']?['name'] ?? '') as String;
  Duration get syncInterval => Duration(minutes: int.tryParse(pref('sync_interval_minutes', '15')) ?? 15);

  Api get api => _api ??= Api(server: server!, token: token, account: accountId, client: _client);

  static Future<Store> load() async {
    final store = Store(await SharedPreferences.getInstance());
    store.restore();
    if (store.signedIn && store.hasWorkspace) store.start();
    return store;
  }

  // Connection and sign-in -------------------------------------------------

  /// Checks the address is an Aquamarine server and records which sign-in
  /// methods it offers. Throws ApiError when it is not reachable.
  Future<void> setServer(String url) async {
    final clean = url.trim().replaceAll(RegExp(r'/+$'), '');
    final info = await Api(server: clean, client: _client).serverInfo();
    if (info['name'] != 'Aquamarine') throw ApiError(0, 'That address is not an Aquamarine server.');
    final methods = (info['sign_in'] as Map?) ?? const {};
    await _prefs.setBool('signin_github', methods['github'] == true);
    await _prefs.setBool('signin_email', methods['email'] == true);
    await _prefs.setString('server', clean);
    _api = null;
    notifyListeners();
  }

  Future<void> clearServer() async {
    for (final key in ['server', 'signin_github', 'signin_email']) {
      await _prefs.remove(key);
    }
    _api = null;
    notifyListeners();
  }

  Future<void> requestCode(String email) => api.requestCode(email);

  Future<void> redeemCode(String code) async {
    await _finishSignIn(await api.redeemCode(code, _deviceName()));
  }

  Future<Json> githubDeviceCode() => api.githubDeviceCode();

  /// One poll of the GitHub device flow. True once signed in.
  /// One poll of GitHub's device flow. Signed in when the result is `done`;
  /// `slow_down` means wait 5 more seconds before the next poll.
  Future<String> githubPoll(String deviceCode) async {
    final result = await api.githubToken(deviceCode, _deviceName());
    if (result['token'] == null) return result['status'] as String? ?? 'pending';
    await _finishSignIn(result);
    return 'done';
  }

  Future<void> _finishSignIn(Json result) async {
    await _prefs.setString('token', result['token'] as String);
    await _prefs.setBool('needs_profile', result['user'] == null);
    _api = null;
    await _takeAccounts(result);
  }

  /// First sign-in: name and timezone make the user and a personal workspace.
  Future<void> createProfile(String name) async {
    final result = await api.createProfile(name, DateTime.now().timeZoneName);
    await _prefs.setBool('needs_profile', false);
    await _takeAccounts(result);
  }

  Future<void> createWorkspace(String name) async {
    final account = await api.createWorkspace(name);
    accounts = [...accounts, account];
    await chooseWorkspace(account['id'] as String);
  }

  Future<void> _takeAccounts(Json result) async {
    accounts = (result['accounts'] as List).cast<Json>();
    if (accounts.length == 1) {
      await chooseWorkspace(accounts.single['id'] as String);
    } else {
      notifyListeners();
    }
  }

  Future<void> chooseWorkspace(String id) async {
    await _prefs.setString('account', id);
    await _prefs.setInt('cursor', 0);
    _api = null;
    _clearRecords();
    start();
  }

  Future<void> signOut() async {
    _timer?.cancel();
    try {
      await api.signOut();
    } on ApiError {
      // The token is dropped locally either way.
    }
    for (final key in ['token', 'account', 'cursor', 'snapshot', 'needs_profile']) {
      await _prefs.remove(key);
    }
    _api = null;
    me = null;
    accounts = [];
    _clearRecords();
    notifyListeners();
  }

  Future<void> switchWorkspace(String id) async {
    _timer?.cancel();
    await chooseWorkspace(id);
  }

  // Sync -------------------------------------------------------------------

  void start() {
    refresh();
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) => sync());
  }

  /// Full fetch. Used on sign-in, workspace switch, and pull to refresh.
  Future<void> refresh() async {
    if (syncing) return;
    syncing = true;
    error = null;
    notifyListeners();
    try {
      final results = await Future.wait([api.me(), api.today(), api.tasks(), api.projects(), api.pages(), api.routines()]);
      me = results[0] as Json;
      today = results[1] as Json;
      _replace(tasks, results[2] as List);
      _replace(projects, results[3] as List);
      _replace(pages, results[4] as List);
      _replace(routines, results[5] as List);
      await _prefs.setInt('cursor', me!['cursor'] as int);
      accounts = (me!['accounts'] as List).cast<Json>();
      syncedAt = DateTime.now();
      await _snapshot();
    } on ApiError catch (e) {
      _fail(e);
    } finally {
      syncing = false;
      notifyListeners();
    }
  }

  /// Incremental fetch from the change feed.
  Future<void> sync() async {
    if (syncing || !hasWorkspace) return;
    syncing = true;
    try {
      var touched = false;
      var more = true;
      while (more) {
        final feed = await api.changes(cursor);
        for (final change in (feed['changes'] as List).cast<Json>()) {
          touched = _apply(change) || touched;
        }
        await _prefs.setInt('cursor', feed['cursor'] as int);
        more = feed['more'] == true;
      }
      if (touched || today == null) today = await api.today();
      error = null;
      syncedAt = DateTime.now();
      await _snapshot();
    } on ApiError catch (e) {
      _fail(e);
    } finally {
      syncing = false;
      notifyListeners();
    }
  }

  bool _apply(Json change) {
    final type = change['type'] as String;
    final id = change['record_id'] as String;
    final record = change['record'] as Json?;
    final map = switch (type) {
      'Task' => tasks,
      'Project' => projects,
      'Page' => pages,
      'Routine' => routines,
      _ => null,
    };
    if (map == null) return type == 'CalendarEvent' || type == 'RoutineRun';
    if (record == null || change['action'] == 'destroy') {
      map.remove(id);
    } else if (type == 'Task' && record['parent_id'] != null) {
      return true;
    } else {
      map[id] = type == 'Page' ? {...?pages[id], ...record} : record;
    }
    return true;
  }

  void _fail(ApiError e) {
    error = e.message;
    if (e.unauthenticated) {
      _prefs.remove('token');
      _prefs.remove('account');
      _api = null;
      _timer?.cancel();
    }
  }

  // Writes -----------------------------------------------------------------

  Future<List<Json>> capture(String text) async {
    final result = await api.capture(text);
    final created = (result['tasks'] as List).cast<Json>();
    for (final task in created) {
      tasks[task['id'] as String] = task;
    }
    notifyListeners();
    unawaited(sync());
    return created;
  }

  Future<void> completeTask(String id) => _write(() => api.completeTask(id));
  Future<void> reopenTask(String id) => _write(() => api.reopenTask(id));
  Future<void> updateTask(String id, Json attrs) => _write(() => api.updateTask(id, attrs));

  Future<void> _write(Future<Json> Function() call) async {
    final task = await call();
    tasks[task['id'] as String] = task;
    notifyListeners();
    unawaited(sync());
  }

  /// Fetches a page with its body; the list endpoint leaves bodies out.
  Future<Json> loadPage(String id) => _putPage(() => api.page(id));
  Future<Json> createPage(String title, String body) => _putPage(() => api.createPage(title, body));
  Future<Json> updatePage(String id, Json attrs) => _putPage(() => api.updatePage(id, attrs));

  Future<Json> _putPage(Future<Json> Function() call) async {
    final page = await call();
    pages[page['id'] as String] = page;
    notifyListeners();
    return page;
  }

  Future<void> updatePreferences(Json prefs) async {
    me = await api.updatePreferences(prefs);
    await _snapshot();
    notifyListeners();
  }

  // Views ------------------------------------------------------------------

  List<Json> get inbox => tasks.values.where((t) => t['status'] == 'inbox').toList()..sort(_byPosition);
  List<Json> get openTasks => tasks.values.where((t) => t['status'] != 'done').toList()..sort(_byPosition);
  List<Json> get routineList => routines.values.toList()..sort((a, b) => (a['name'] as String).compareTo(b['name'] as String));
  List<Json> get pageList => pages.values.toList()
    ..sort((a, b) => (b['updated_at'] as String? ?? '').compareTo(a['updated_at'] as String? ?? ''));
  Json? project(String? id) => id == null ? null : projects[id];

  static int _byPosition(Json a, Json b) {
    final p = ((a['position'] ?? 0) as num).compareTo((b['position'] ?? 0) as num);
    return p != 0 ? p : (a['created_at'] as String? ?? '').compareTo(b['created_at'] as String? ?? '');
  }

  // Persistence ------------------------------------------------------------

  Future<void> _snapshot() => _prefs.setString(
        'snapshot',
        jsonEncode({
          'me': me,
          'today': today,
          'tasks': tasks.values.toList(),
          'projects': projects.values.toList(),
          'pages': pages.values.toList(),
          'routines': routines.values.toList(),
          'syncedAt': syncedAt?.toIso8601String(),
        }),
      );

  void restore() {
    final raw = _prefs.getString('snapshot');
    if (raw == null) return;
    try {
      final data = jsonDecode(raw) as Json;
      me = data['me'] as Json?;
      today = data['today'] as Json?;
      _replace(tasks, data['tasks'] as List);
      _replace(projects, data['projects'] as List);
      _replace(pages, data['pages'] as List);
      _replace(routines, data['routines'] as List);
      accounts = ((me?['accounts'] ?? []) as List).cast<Json>();
      syncedAt = parse(data['syncedAt']);
    } catch (_) {
      _prefs.remove('snapshot');
    }
  }

  static DateTime? parse(dynamic v) => v is String ? DateTime.tryParse(v) : null;

  void _replace(Map<String, Json> map, List records) {
    map
      ..clear()
      ..addEntries(records.cast<Json>().map((r) => MapEntry(r['id'] as String, r)));
  }

  void _clearRecords() {
    today = null;
    tasks.clear();
    projects.clear();
    pages.clear();
    routines.clear();
  }

  String _deviceName() {
    if (Platform.isAndroid) return 'Android app';
    if (Platform.isLinux) return 'Linux app';
    return '${Platform.operatingSystem} app';
  }

  bool _disposed = false;

  // A sync in flight when the store goes away must not notify a dead tree.
  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    super.dispose();
  }
}
