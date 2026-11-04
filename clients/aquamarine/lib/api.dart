import 'dart:convert';

import 'package:http/http.dart' as http;

class ApiError implements Exception {
  ApiError(this.status, this.message);
  final int status;
  final String message;

  bool get unauthenticated => status == 401;

  @override
  String toString() => message;
}

/// JSON client for /api/v1. Device tokens come from the sign-in flow; the
/// workspace goes in a header so one token serves every workspace.
class Api {
  Api({required this.server, this.token, this.account, http.Client? client})
      : _client = client ?? http.Client();

  final String server;
  String? token;
  String? account;
  final http.Client _client;

  Uri _uri(String path, [Map<String, String>? query]) =>
      Uri.parse('$server/api/v1$path').replace(queryParameters: query);

  Map<String, String> get _headers => {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': ?(token == null ? null : 'Bearer $token'),
        'X-Aquamarine-Account': ?account,
      };

  Future<dynamic> _send(String method, String path,
      {Map<String, String>? query, Object? body}) async {
    final request = http.Request(method, _uri(path, query))
      ..headers.addAll(_headers);
    if (body != null) request.body = jsonEncode(body);
    final http.Response response;
    try {
      response = await http.Response.fromStream(
          await _client.send(request).timeout(const Duration(seconds: 20)));
    } on http.ClientException catch (e) {
      throw ApiError(0, 'Could not reach $server: ${e.message}');
    } catch (e) {
      throw ApiError(0, 'Could not reach $server');
    }
    if (response.statusCode == 204) return null;
    final decoded = response.body.isEmpty ? null : jsonDecode(response.body);
    if (response.statusCode >= 400) {
      final message = decoded is Map && decoded['error'] is String
          ? decoded['error'] as String
          : 'Request failed (${response.statusCode})';
      throw ApiError(response.statusCode, message);
    }
    return decoded;
  }

  Future<dynamic> get(String path, [Map<String, String>? query]) =>
      _send('GET', path, query: query);
  Future<dynamic> post(String path, [Object? body]) =>
      _send('POST', path, body: body ?? {});
  Future<dynamic> patch(String path, Object body) =>
      _send('PATCH', path, body: body);
  Future<dynamic> delete(String path) => _send('DELETE', path);

  // Sign-in
  Future<Map<String, dynamic>> serverInfo() async =>
      (await get('/server')) as Map<String, dynamic>;
  Future<void> requestCode(String email) =>
      post('/session/code', {'email_address': email});
  Future<Map<String, dynamic>> redeemCode(String code, String deviceName) async =>
      (await post('/session', {'code': code, 'device_name': deviceName}))
          as Map<String, dynamic>;
  Future<Map<String, dynamic>> githubDeviceCode() async =>
      (await post('/session/github/device')) as Map<String, dynamic>;
  /// `{status: pending | slow_down}` until approved, then the session.
  Future<Map<String, dynamic>> githubToken(String deviceCode, String deviceName) async =>
      ((await post('/session/github/token', {'device_code': deviceCode, 'device_name': deviceName}))
          as Map<String, dynamic>?) ?? const {'status': 'pending'};
  Future<void> signOut() => delete('/session');
  Future<Map<String, dynamic>> createProfile(String name, String timezone) async =>
      (await post('/profile', {'name': name, 'timezone': timezone})) as Map<String, dynamic>;
  Future<Map<String, dynamic>> createWorkspace(String name) async =>
      (await post('/accounts', {'name': name})) as Map<String, dynamic>;

  // Workspace
  Future<Map<String, dynamic>> me() async =>
      (await get('/me')) as Map<String, dynamic>;
  Future<Map<String, dynamic>> updatePreferences(Map<String, dynamic> prefs) async =>
      (await patch('/me', {'preferences': prefs})) as Map<String, dynamic>;
  Future<Map<String, dynamic>> today([String? date]) async =>
      (await get('/today', date == null ? null : {'date': date}))
          as Map<String, dynamic>;
  Future<Map<String, dynamic>> changes(int since) async =>
      (await get('/changes', {'since': '$since'})) as Map<String, dynamic>;

  // Records
  Future<List<dynamic>> tasks({String? status}) async =>
      (await get('/tasks', status == null ? null : {'status': status})) as List;
  Future<List<dynamic>> projects() async => (await get('/projects')) as List;
  Future<List<dynamic>> pages() async => (await get('/pages')) as List;
  Future<Map<String, dynamic>> page(String id) async =>
      (await get('/pages/$id')) as Map<String, dynamic>;
  Future<Map<String, dynamic>> createPage(String title, String body) async =>
      (await post('/pages', {'title': title, 'body': body})) as Map<String, dynamic>;
  Future<Map<String, dynamic>> updatePage(String id, Map<String, dynamic> attrs) async =>
      (await patch('/pages/$id', attrs)) as Map<String, dynamic>;
  Future<List<dynamic>> routines() async => (await get('/routines')) as List;
  Future<Map<String, dynamic>> routine(String id) async =>
      (await get('/routines/$id')) as Map<String, dynamic>;

  Future<Map<String, dynamic>> capture(String text) async =>
      (await post('/captures', {'text': text, 'source': 'api'}))
          as Map<String, dynamic>;
  Future<Map<String, dynamic>> completeTask(String id) async =>
      (await post('/tasks/$id/complete')) as Map<String, dynamic>;
  Future<Map<String, dynamic>> reopenTask(String id) async =>
      (await post('/tasks/$id/reopen')) as Map<String, dynamic>;
  Future<Map<String, dynamic>> updateTask(String id, Map<String, dynamic> attrs) async =>
      (await patch('/tasks/$id', attrs)) as Map<String, dynamic>;

  Future<Map<String, dynamic>> startRun(String routineId, {String? finishBy}) async =>
      (await post('/routines/$routineId/runs', {'finish_by': ?finishBy})) as Map<String, dynamic>;
  Future<Map<String, dynamic>> run(String routineId, String runId) async =>
      (await get('/routines/$routineId/runs/$runId')) as Map<String, dynamic>;
  Future<Map<String, dynamic>> advanceRun(String routineId, String runId, String outcome) async =>
      (await post('/routines/$routineId/runs/$runId/advance', {'outcome': outcome}))
          as Map<String, dynamic>;
  Future<Map<String, dynamic>> deferRun(String routineId, String runId) async =>
      (await post('/routines/$routineId/runs/$runId/defer')) as Map<String, dynamic>;
  Future<Map<String, dynamic>> abandonRun(String routineId, String runId) async =>
      (await post('/routines/$routineId/runs/$runId/abandon')) as Map<String, dynamic>;
}
