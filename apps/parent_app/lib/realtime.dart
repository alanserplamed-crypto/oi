import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:web_socket_channel/io.dart';
import 'api.dart';

/// Guardian realtime channel: broadcasts backend events (device online/offline, status, alerts...).
class Realtime {
  final _events = StreamController<Map<String, dynamic>>.broadcast();
  Stream<Map<String, dynamic>> get events => _events.stream;
  IOWebSocketChannel? _ch;
  Timer? _retry;
  Timer? _ping;
  int _backoff = 2;
  bool _stopped = true;
  bool connected = false;

  void start() { _stopped = false; _connect(); }

  void stop() {
    _stopped = true;
    _retry?.cancel(); _ping?.cancel();
    _ch?.sink.close();
    connected = false;
  }

  Future<void> _connect() async {
    if (_stopped) return;
    try {
      final token = await api.freshAccessToken();
      if (token == null) return;
      final url = '${api.server.replaceFirst(RegExp(r'^http'), 'ws').replaceAll(RegExp(r'/+$'), '')}/v1/ws';
      final ws = await WebSocket.connect(url, headers: {'authorization': 'Bearer $token'}).timeout(const Duration(seconds: 15));
      ws.pingInterval = const Duration(seconds: 25);
      _ch = IOWebSocketChannel(ws);
      connected = true; _backoff = 2;
      _events.add({'kind': '_connected'});
      _ch!.stream.listen((raw) {
        final m = jsonDecode(raw as String) as Map<String, dynamic>;
        if (m['type'] == 'event') _events.add(m['event'] as Map<String, dynamic>);
      }, onDone: _down, onError: (_) => _down());
    } catch (_) {
      // Token may be expired: force a refresh next time.
      try { await api.get('/v1/me'); } catch (_) {}
      _down();
    }
  }

  void _down() {
    connected = false;
    _events.add({'kind': '_disconnected'});
    if (_stopped) return;
    _retry?.cancel();
    _retry = Timer(Duration(seconds: _backoff), _connect);
    _backoff = (_backoff * 2).clamp(2, 120);
  }
}

final realtime = Realtime();
