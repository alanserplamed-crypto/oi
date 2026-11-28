import 'package:flutter/material.dart';

String ago(String? iso) {
  if (iso == null) return 'nunca';
  final d = DateTime.now().difference(DateTime.parse(iso).toLocal());
  if (d.inMinutes < 1) return 'agora';
  if (d.inMinutes < 60) return 'há ${d.inMinutes} min';
  if (d.inHours < 24) return 'há ${d.inHours} h';
  return 'há ${d.inDays} d';
}

String minutes(int seconds) {
  final m = seconds ~/ 60;
  return m >= 60 ? '${m ~/ 60} h ${m % 60} min' : '$m min';
}

String today() => DateTime.now().toIso8601String().substring(0, 10);

void snack(BuildContext ctx, String msg) => ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(msg)));

Future<T?> guard<T>(BuildContext ctx, Future<T> Function() f) async {
  try {
    return await f();
  } catch (e) {
    if (ctx.mounted) snack(ctx, e.toString());
    return null;
  }
}

const alertLabels = {
  'sos': '🆘 SOS',
  'time_request': '⏱️ Pedido de mais tempo',
  'geofence_enter': '📍 Chegou em',
  'geofence_exit': '📍 Saiu de',
  'device_offline': '📴 Dispositivo desconectado',
  'permission_lost': '⚠️ Permissão desativada',
  'tamper': '⚠️ Possível violação',
  'blocked_attempt': '⛔ Tentativa bloqueada',
  'low_battery': '🔋 Bateria baixa',
};
