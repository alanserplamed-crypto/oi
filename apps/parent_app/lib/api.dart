import 'dart:async';
import 'dart:convert';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

class ApiError implements Exception {
  final int status;
  final String code;
  ApiError(this.status, this.code);
  @override
  String toString() => switch (code) {
        'invalid_credentials' => 'E-mail ou senha incorretos',
        'email_in_use' => 'Este e-mail já está cadastrado',
        'validation_error' => 'Dados inválidos',
        'network' => 'Sem conexão com o servidor',
        _ => 'Erro $status: $code',
      };
}

/// REST client for the backend. Tokens live in the platform keystore/keychain.
class Api {
  static const _storage = FlutterSecureStorage();
  String server = '';
  String? _access;
  String? _refresh;
  String? familyId;
  Future<void>? _refreshing;

  String? get accessToken => _access;
  bool get loggedIn => _refresh != null;

  Future<void> load() async {
    server = await _storage.read(key: 'server') ?? '';
    _refresh = await _storage.read(key: 'refresh');
    familyId = await _storage.read(key: 'familyId');
  }

  Future<void> _saveSession(Map<String, dynamic> r) async {
    _access = r['accessToken'];
    _refresh = r['refreshToken'];
    await _storage.write(key: 'refresh', value: _refresh);
    await _storage.write(key: 'server', value: server);
  }

  Future<void> register(String email, String password, String name) async {
    final r = await _send('POST', '/v1/auth/register', body: {'email': email, 'password': password, 'displayName': name}, auth: false);
    await _saveSession(r);
    familyId = r['familyId'];
    await _storage.write(key: 'familyId', value: familyId);
  }

  Future<void> login(String email, String password) async {
    final r = await _send('POST', '/v1/auth/login', body: {'email': email, 'password': password}, auth: false);
    await _saveSession(r);
    final me = await get('/v1/me');
    familyId = (me['families'] as List).first['id'];
    await _storage.write(key: 'familyId', value: familyId);
  }

  Future<void> logout() async {
    try { await post('/v1/auth/logout'); } catch (_) {}
    _access = null; _refresh = null; familyId = null;
    await _storage.deleteAll();
  }

  /// Ensures a valid access token (used before opening the WebSocket).
  Future<String?> freshAccessToken() async {
    if (_access == null && _refresh != null) await _doRefresh();
    return _access;
  }

  Future<void> _doRefresh() {
    return _refreshing ??= () async {
      try {
        final r = await _send('POST', '/v1/auth/refresh', body: {'refreshToken': _refresh}, auth: false);
        await _saveSession(r);
      } on ApiError catch (e) {
        if (e.status == 401) { _access = null; _refresh = null; await _storage.delete(key: 'refresh'); }
        rethrow;
      } finally {
        _refreshing = null;
      }
    }();
  }

  String get fam => '/v1/families/$familyId';

  Future<Map<String, dynamic>> get(String path) => _send('GET', path);
  Future<Map<String, dynamic>> post(String path, [Object? body]) => _send('POST', path, body: body);
  Future<Map<String, dynamic>> put(String path, Object body) => _send('PUT', path, body: body);
  Future<Map<String, dynamic>> delete(String path) => _send('DELETE', path);

  Future<Map<String, dynamic>> _send(String method, String path, {Object? body, bool auth = true, bool retried = false}) async {
    if (auth && _access == null && _refresh != null) await _doRefresh();
    final req = http.Request(method, Uri.parse(server.replaceAll(RegExp(r'/+$'), '') + path));
    if (body != null) { req.headers['content-type'] = 'application/json'; req.body = jsonEncode(body); }
    if (auth && _access != null) req.headers['authorization'] = 'Bearer $_access';
    final http.Response res;
    try {
      res = await http.Response.fromStream(await req.send().timeout(const Duration(seconds: 20)));
    } on Exception {
      throw ApiError(0, 'network');
    }
    if (res.statusCode == 401 && auth && !retried && _refresh != null) {
      _access = null;
      await _doRefresh();
      return _send(method, path, body: body, auth: auth, retried: true);
    }
    final data = res.body.isEmpty ? <String, dynamic>{} : jsonDecode(utf8.decode(res.bodyBytes)) as Map<String, dynamic>;
    if (res.statusCode >= 400) throw ApiError(res.statusCode, data['error']?.toString() ?? 'error');
    return data;
  }
}

final api = Api();
