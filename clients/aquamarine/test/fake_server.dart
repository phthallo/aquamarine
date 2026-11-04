import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

/// An in-memory stand-in for the Rails API, enough for the screens the app
/// has. It keeps a change feed so sync tests can replay it.
class FakeServer {
  final tasks = <String, Map<String, dynamic>>{};
  final pages = <String, Map<String, dynamic>>{};
  final changes = <Map<String, dynamic>>[];
  final requests = <String>[];
  String? token;
  String? lastCode;
  String? lastEmail;
  /// How many device-flow polls answer "pending" before the token is issued.
  int githubPendingPolls = 1;
  /// Pending polls answer slow_down instead, as GitHub does to a fast client.
  bool githubSlowDown = false;
  /// Which sign-in methods GET /server advertises.
  Map<String, bool> signIn = {'github': true, 'email': true};
  /// When true, signing in yields an identity with no user or workspace yet.
  bool newUser = false;
  final accounts = <Map<String, dynamic>>[{'id': 'acct-1', 'name': "Sam's workspace"}];
  Map<String, dynamic> preferences = {'theme': 'system', 'accent': 'blue', 'font': 'sans', 'density': 'comfortable', 'time_format': '24h', 'start_page': 'today', 'sync_interval_minutes': 15};
  int _ids = 0;

  int get cursor => changes.length;

  http.Client get client => MockClient(_handle);

  Map<String, dynamic> addTask(String title, {String status = 'inbox', String? scheduledAt, int? minutes}) {
    final id = 'task-${++_ids}';
    final task = {
      'id': id,
      'title': title,
      'status': status,
      'priority': 0,
      'duration_minutes': minutes,
      'scheduled_at': scheduledAt,
      'due_on': null,
      'project_id': null,
      'parent_id': null,
      'tags': <String>[],
      'position': _ids,
      'created_at': '2026-11-02T08:00:00Z',
      'updated_at': '2026-11-02T08:00:00Z',
    };
    tasks[id] = task;
    _record('Task', id, 'create', task);
    return task;
  }

  Map<String, dynamic> _putPage(Map<String, dynamic> attrs, [String? existing]) {
    final id = existing ?? 'page-${++_ids}';
    final page = {
      'id': id,
      'title': '',
      'body': '',
      'icon': '',
      'favorite': false,
      'template': false,
      'tags': <String>[],
      'created_at': '2026-11-02T08:00:00Z',
      ...?pages[id],
      ...attrs,
      'updated_at': '2026-11-02T09:00:00Z',
    };
    pages[id] = page;
    _record('Page', id, existing == null ? 'create' : 'update', {...page}..remove('body'));
    return page;
  }

  void destroyTask(String id) {
    tasks.remove(id);
    _record('Task', id, 'destroy', null);
  }

  void _record(String type, String id, String action, Map<String, dynamic>? record) {
    changes.add({'id': changes.length + 1, 'type': type, 'record_id': id, 'action': action, 'at': '2026-11-02T08:00:00Z', 'record': record});
  }

  Future<http.Response> _handle(http.Request request) async {
    final path = request.url.path.replaceFirst('/api/v1', '');
    requests.add('${request.method} $path');
    final body = request.body.isEmpty ? <String, dynamic>{} : jsonDecode(request.body) as Map<String, dynamic>;
    final authed = token != null && request.headers['Authorization'] == 'Bearer $token';

    if (request.method == 'GET' && path == '/server') {
      return _json({'name': 'Aquamarine', 'origin': 'http://test', 'sign_in': signIn});
    }
    if (request.method == 'POST' && path == '/session/code') {
      lastEmail = body['email_address'] as String;
      lastCode = 'ABCD1234';
      return http.Response('', 202);
    }
    if (request.method == 'POST' && path == '/session') {
      if (body['code'] != lastCode) return _json({'error': 'That code has expired. Request a new one.'}, 401);
      lastCode = null;
      return _signedIn();
    }
    if (request.method == 'POST' && path == '/session/github/device') {
      return _json({'device_code': 'dev-1', 'user_code': 'ABCD-1234', 'verification_uri': 'https://github.com/login/device', 'expires_in': 900, 'interval': 1});
    }
    if (request.method == 'POST' && path == '/session/github/token') {
      if (body['device_code'] != 'dev-1') return _json({'error': 'GitHub sign-in failed: bad code.'}, 401);
      if (githubPendingPolls-- > 0) return _json({'status': githubSlowDown ? 'slow_down' : 'pending'}, 202);
      return _signedIn();
    }
    if (!authed) return _json({'error': 'unauthenticated'}, 401);
    if (request.method == 'DELETE' && path == '/session') {
      token = null;
      return http.Response('', 204);
    }
    if (request.method == 'POST' && path == '/profile') {
      if (!newUser) return _json({'error': 'profile already set up'}, 409);
      newUser = false;
      return _json({'user': {'id': 'user-1', 'name': body['name']}, 'accounts': [{'id': 'acct-1', 'name': "${body['name']}'s workspace"}]}, 201);
    }
    if (request.method == 'POST' && path == '/accounts') {
      final account = {'id': 'acct-${++_ids}', 'name': body['name']};
      accounts.add(account);
      return _json(account, 201);
    }

    switch ((request.method, path)) {
      case ('GET', '/me'):
        return _json(_me());
      case ('PATCH', '/me'):
        preferences = {...preferences, ...(body['preferences'] as Map<String, dynamic>)};
        return _json(_me());
      case ('GET', '/today'):
        final scheduled = tasks.values.where((t) => t['scheduled_at'] != null && t['status'] != 'done').toList();
        return _json({
          'date': '2026-11-02',
          'scheduled': scheduled,
          'due': [],
          'overdue': [],
          'events': [],
          'routines': [],
          'inbox_count': tasks.values.where((t) => t['status'] == 'inbox').length,
          'next_task': scheduled.firstOrNull,
        });
      case ('GET', '/changes'):
        final since = int.parse(request.url.queryParameters['since'] ?? '0');
        final slice = changes.where((c) => (c['id'] as int) > since).toList();
        return _json({'cursor': slice.isEmpty ? since : slice.last['id'], 'more': false, 'changes': slice});
      case ('GET', '/tasks'):
        return _json(tasks.values.toList());
      case ('GET', '/projects') || ('GET', '/routines'):
        return _json([]);
      case ('GET', '/pages'):
        return _json([for (final p in pages.values) {...p}..remove('body')]);
      case ('POST', '/pages'):
        return _json(_putPage(body), 201);
      case ('POST', '/captures'):
        final task = addTask(body['text'] as String);
        return _json({'tasks': [task]}, 201);
    }
    final pageId = RegExp(r'^/pages/([^/]+)$').firstMatch(path)?.group(1);
    if (pageId != null && pages.containsKey(pageId)) {
      return _json(request.method == 'PATCH' ? _putPage(body, pageId) : pages[pageId]!);
    }
    final complete = RegExp(r'^/tasks/([^/]+)/complete$').firstMatch(path);
    if (request.method == 'POST' && complete != null) {
      final task = tasks[complete.group(1)]!;
      task['status'] = 'done';
      _record('Task', task['id'] as String, 'update', task);
      return _json(task);
    }
    return _json({'error': 'not found'}, 404);
  }

  http.Response _signedIn() {
    token = 'tok-${++_ids}';
    return _json({
      'token': token,
      'user': newUser ? null : {'id': 'user-1', 'name': 'Sam'},
      'accounts': newUser ? [] : [{'id': 'acct-1', 'name': "Sam's workspace"}],
    }, 201);
  }

  Map<String, dynamic> _me() => {
        'user': {'id': 'user-1', 'name': 'Sam', 'email_address': 'sam@aquamarine.test'},
        'account': {'id': 'acct-1', 'name': "Sam's workspace", 'preferences': preferences},
        'accounts': accounts,
        'cursor': cursor,
      };

  http.Response _json(Object body, [int status = 200]) =>
      http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});
}
