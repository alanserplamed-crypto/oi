import 'package:flutter/material.dart';
import '../api.dart';
import '../util.dart';

class AlertsScreen extends StatefulWidget {
  const AlertsScreen({super.key});
  @override
  State<AlertsScreen> createState() => _AlertsScreenState();
}

class _AlertsScreenState extends State<AlertsScreen> {
  List alerts = [];
  Map<String, String> deviceNames = {};

  @override
  void initState() { super.initState(); load(); }

  Future<void> load() async {
    final r = await guard(context, () => api.get('${api.fam}/alerts?limit=100'));
    if (!mounted) return;
    final d = await guard(context, () => api.get('${api.fam}/devices'));
    if (!mounted || r == null) return;
    setState(() { alerts = r['alerts']; deviceNames = {for (final x in (d?['devices'] as List? ?? [])) x['id'] as String: x['name'] as String}; });
    for (final a in alerts.where((a) => a['readAt'] == null && a['type'] != 'time_request')) { api.post('${api.fam}/alerts/${a['id']}/read'); }
  }

  Future<void> decide(Map a, bool approve) async {
    await guard(context, () => api.post('${api.fam}/alerts/${a['id']}/decision', {'approve': approve}));
    load();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Alertas')),
        body: RefreshIndicator(
          onRefresh: load,
          child: ListView(children: [
            if (alerts.isEmpty) const Padding(padding: EdgeInsets.all(32), child: Text('Nenhum alerta.', textAlign: TextAlign.center)),
            for (final a in alerts) _tile(a),
          ]),
        ),
      );

  Widget _tile(Map a) {
    final p = (a['payload'] as Map?) ?? {};
    final decision = p['decision'] as Map?;
    final dev = deviceNames[a['deviceId']] ?? 'dispositivo';
    final detail = switch (a['type']) {
      'time_request' => '$dev pediu +${p['minutes']} min${p['appId'] != null ? ' em ${p['appId']}' : ''}${p['reason'] != null ? ': "${p['reason']}"' : ''}',
      'geofence_enter' || 'geofence_exit' => '$dev · ${p['name']}',
      'permission_lost' => '$dev desativou: ${(p['permissions'] as List?)?.join(', ')}',
      'sos' => '$dev pediu ajuda${p['lat'] != null ? ' em ${p['lat'].toStringAsFixed(5)}, ${p['lng'].toStringAsFixed(5)}' : ''}',
      _ => dev,
    };
    return ListTile(
      tileColor: a['type'] == 'sos' ? Colors.red.withValues(alpha: 0.15) : null,
      title: Text(alertLabels[a['type']] ?? a['type']),
      subtitle: Text('$detail\n${ago(a['createdAt'])}${decision != null ? ' · ${decision['approved'] == true ? 'aprovado' : 'recusado'}' : ''}'),
      isThreeLine: true,
      trailing: a['type'] == 'time_request' && decision == null
          ? Row(mainAxisSize: MainAxisSize.min, children: [
              IconButton(icon: const Icon(Icons.check, color: Colors.green), onPressed: () => decide(a, true)),
              IconButton(icon: const Icon(Icons.close, color: Colors.red), onPressed: () => decide(a, false)),
            ])
          : null,
    );
  }
}
