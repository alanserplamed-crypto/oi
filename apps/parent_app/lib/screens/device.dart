import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import '../api.dart';
import '../realtime.dart';
import '../util.dart';

class DeviceScreen extends StatefulWidget {
  final Map device;
  const DeviceScreen({super.key, required this.device});
  @override
  State<DeviceScreen> createState() => _DeviceScreenState();
}

class _DeviceScreenState extends State<DeviceScreen> {
  late Map d = widget.device;
  Map? usage;
  List locations = [];
  StreamSubscription? sub;
  final pending = <String, String>{}; // commandId -> type
  String get id => d['id'];
  String get base => '${api.fam}/devices/$id';

  @override
  void initState() {
    super.initState();
    sub = realtime.events.listen((e) {
      if (e['deviceId'] != id) return;
      switch (e['kind']) {
        case 'command_result':
          final t = pending.remove(e['commandId']);
          if (t != null && mounted) snack(context, '${_cmdLabel(t)}: ${e['status'] == 'done' ? 'concluído' : 'falhou (${e['result']?['error']})'}');
          if (t == 'locate') loadLocations();
        case 'location':
          loadLocations();
        case 'usage_updated':
          loadUsage();
        case 'device_online' || 'device_offline' || 'device_status':
          refresh();
      }
    });
    loadUsage(); loadLocations();
  }

  @override
  void dispose() { sub?.cancel(); super.dispose(); }

  Future<void> refresh() async {
    final r = await guard(context, () => api.get('${api.fam}/devices'));
    final m = (r?['devices'] as List?)?.firstWhere((x) => x['id'] == id, orElse: () => null);
    if (m != null && mounted) setState(() => d = m);
  }

  Future<void> loadUsage() async {
    final r = await guard(context, () => api.get('$base/usage?day=${today()}'));
    if (r != null && mounted) setState(() => usage = r);
  }

  Future<void> loadLocations() async {
    final since = DateTime.now().toUtc().subtract(const Duration(hours: 24)).toIso8601String();
    final r = await guard(context, () => api.get('$base/locations?since=$since'));
    if (r != null && mounted) setState(() => locations = r['locations']);
  }

  String _cmdLabel(String t) => const {'ping': 'Teste de conexão', 'locate': 'Localizar', 'ring': 'Tocar', 'message': 'Mensagem', 'lock_now': 'Pausar', 'unlock': 'Liberar', 'sync_policy': 'Sincronizar'}[t] ?? t;

  Future<void> command(String type, [Map<String, dynamic> payload = const {}]) async {
    final r = await guard(context, () => api.post('$base/commands', {'type': type, 'payload': payload}));
    if (r == null || !mounted) return;
    pending[r['id']] = type;
    snack(context, r['deviceOnline'] == true ? '${_cmdLabel(type)}: enviado' : '${_cmdLabel(type)}: dispositivo offline — será entregue quando reconectar');
  }

  Future<void> sendMessage() async {
    final c = TextEditingController();
    final text = await showDialog<String>(context: context, builder: (ctx) => AlertDialog(
          title: const Text('Mensagem para o dispositivo'),
          content: TextField(controller: c, maxLength: 500, autofocus: true),
          actions: [FilledButton(onPressed: () => Navigator.pop(ctx, c.text.trim()), child: const Text('Enviar'))],
        ));
    if (text != null && text.isNotEmpty) command('message', {'text': text});
  }

  Future<void> revoke() async {
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
          title: const Text('Desvincular dispositivo?'),
          content: const Text('A supervisão será encerrada e o dispositivo perderá o acesso imediatamente.'),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')), FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Desvincular'))],
        ));
    if (ok != true || !mounted) return;
    if (await guard(context, () => api.delete(base)) != null && mounted) Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) {
    final perms = (d['permissions'] as Map?) ?? {};
    final last = locations.isNotEmpty ? locations.first : null;
    return Scaffold(
      appBar: AppBar(title: Text(d['name']), actions: [IconButton(icon: const Icon(Icons.link_off), tooltip: 'Desvincular', onPressed: revoke)]),
      body: RefreshIndicator(
        onRefresh: () async { await refresh(); await loadUsage(); await loadLocations(); },
        child: ListView(padding: const EdgeInsets.all(12), children: [
          Card(child: ListTile(
            leading: Icon(Icons.circle, color: d['online'] == true ? Colors.green : Colors.grey),
            title: Text(d['online'] == true ? 'Online' : 'Offline · visto ${ago(d['lastSeenAt'])}'),
            subtitle: Text('${d['model'] ?? ''} · ${d['osVersion'] ?? ''} · app ${d['appVersion'] ?? '?'}\n'
                'Bateria: ${d['batteryLevel'] ?? '?'}%${d['charging'] == true ? ' (carregando)' : ''} · Rede: ${d['network'] ?? '?'} · Regras v${d['policyVersion'] ?? '?'}'),
            isThreeLine: true,
          )),
          Wrap(spacing: 8, runSpacing: 8, children: [
            ActionChip(avatar: const Icon(Icons.wifi_tethering), label: const Text('Testar conexão'), onPressed: () => command('ping')),
            ActionChip(avatar: const Icon(Icons.my_location), label: const Text('Localizar agora'), onPressed: () => command('locate')),
            ActionChip(avatar: const Icon(Icons.volume_up), label: const Text('Tocar'), onPressed: () => command('ring')),
            ActionChip(avatar: const Icon(Icons.message), label: const Text('Mensagem'), onPressed: sendMessage),
            ActionChip(avatar: const Icon(Icons.pause_circle), label: const Text('Pausar agora'), onPressed: () => command('lock_now')),
            ActionChip(avatar: const Icon(Icons.play_circle), label: const Text('Liberar'), onPressed: () => command('unlock')),
          ]),
          if (perms.isNotEmpty) ...[
            const SizedBox(height: 12),
            Text('Permissões no dispositivo', style: Theme.of(context).textTheme.titleMedium),
            Wrap(spacing: 6, children: [for (final e in perms.entries) Chip(label: Text(e.key), avatar: Icon(e.value == true ? Icons.check : Icons.close, color: e.value == true ? Colors.green : Colors.red, size: 18))]),
          ],
          const SizedBox(height: 12),
          Text('Localização (últimas 24 h)', style: Theme.of(context).textTheme.titleMedium),
          if (last == null)
            const Padding(padding: EdgeInsets.all(8), child: Text('Sem localização. Ative "Compartilhar localização" nas regras e toque em "Localizar agora".'))
          else ...[
            SizedBox(
              height: 260,
              child: FlutterMap(
                options: MapOptions(initialCenter: LatLng(last['lat'], last['lng']), initialZoom: 15),
                children: [
                  TileLayer(urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', userAgentPackageName: 'com.parentalplatform.parent_app'),
                  PolylineLayer(polylines: [Polyline(points: [for (final l in locations) LatLng(l['lat'], l['lng'])], strokeWidth: 3, color: Colors.indigo)]),
                  MarkerLayer(markers: [Marker(point: LatLng(last['lat'], last['lng']), child: const Icon(Icons.location_pin, color: Colors.red, size: 40))]),
                ],
              ),
            ),
            Text('Última: ${ago(last['recordedAt'])} · precisão ${last['accuracy']?.round() ?? '?'} m', style: Theme.of(context).textTheme.bodySmall),
            const Text('© OpenStreetMap contributors', style: TextStyle(fontSize: 10)),
          ],
          const SizedBox(height: 12),
          Text('Uso hoje: ${usage == null ? '…' : minutes(usage!['totalSeconds'])}', style: Theme.of(context).textTheme.titleMedium),
          for (final a in (usage?['apps'] as List? ?? []).take(30))
            ListTile(dense: true, title: Text(a['appLabel'] ?? a['appId']), subtitle: Text(a['appId']), trailing: Text(minutes(a['seconds']))),
        ]),
      ),
    );
  }
}
