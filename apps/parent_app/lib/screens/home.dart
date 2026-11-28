import 'dart:async';
import 'package:flutter/material.dart';
import '../api.dart';
import '../realtime.dart';
import '../util.dart';
import 'alerts.dart';
import 'device.dart';
import 'login.dart';
import 'pair.dart';
import 'rules.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  List children = [], devices = [];
  int unread = 0;
  bool loading = true;
  StreamSubscription? sub;

  @override
  void initState() {
    super.initState();
    realtime.start();
    sub = realtime.events.listen((e) {
      final k = e['kind'];
      if (k == 'alert') {
        final a = e['alert'];
        if (mounted) snack(context, '${alertLabels[a['type']] ?? a['type']} ${a['payload']?['name'] ?? ''}');
      }
      if (['device_online', 'device_offline', 'device_status', 'device_paired', 'device_revoked', 'alert', '_connected'].contains(k)) load();
    });
    load();
  }

  @override
  void dispose() { sub?.cancel(); super.dispose(); }

  Future<void> load() async {
    final r = await guard(context, () async => [await api.get('${api.fam}/children'), await api.get('${api.fam}/devices'), await api.get('${api.fam}/alerts?unreadOnly=true')]);
    if (r == null || !mounted) return;
    setState(() { children = r[0]['children']; devices = r[1]['devices']; unread = (r[2]['alerts'] as List).length; loading = false; });
  }

  Future<void> addChild() async {
    final c = TextEditingController();
    final name = await showDialog<String>(context: context, builder: (ctx) => AlertDialog(
          title: const Text('Novo perfil supervisionado'),
          content: TextField(controller: c, autofocus: true, decoration: const InputDecoration(labelText: 'Nome')),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancelar')), FilledButton(onPressed: () => Navigator.pop(ctx, c.text.trim()), child: const Text('Criar'))],
        ));
    if (name == null || name.isEmpty || !mounted) return;
    await guard(context, () => api.post('${api.fam}/children', {'name': name}));
    load();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Família'), actions: [
          IconButton(icon: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const Icon(Icons.notifications)),
              onPressed: () async { await Navigator.push(context, MaterialPageRoute(builder: (_) => const AlertsScreen())); load(); }),
          PopupMenuButton(itemBuilder: (_) => [const PopupMenuItem(value: 'logout', child: Text('Sair'))], onSelected: (_) async {
            realtime.stop();
            await api.logout();
            if (context.mounted) Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => const LoginScreen()));
          }),
        ]),
        floatingActionButton: FloatingActionButton.extended(onPressed: addChild, icon: const Icon(Icons.person_add), label: const Text('Perfil')),
        body: loading
            ? const Center(child: CircularProgressIndicator())
            : RefreshIndicator(
                onRefresh: load,
                child: ListView(padding: const EdgeInsets.all(12), children: [
                  if (children.isEmpty) const Padding(padding: EdgeInsets.all(32), child: Text('Crie um perfil para cada criança e depois vincule os dispositivos dela.', textAlign: TextAlign.center)),
                  for (final c in children) _childCard(c),
                ]),
              ),
      );

  Widget _childCard(Map c) {
    final devs = devices.where((d) => d['childId'] == c['id']).toList();
    return Card(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        ListTile(
          title: Text(c['name'], style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 18)),
          trailing: IconButton(icon: const Icon(Icons.rule), tooltip: 'Regras',
              onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => RulesScreen(childId: c['id'], childName: c['name'], devices: devs)))),
        ),
        for (final d in devs)
          ListTile(
            leading: Icon(d['platform'] == 'windows' ? Icons.computer : Icons.phone_android, color: d['online'] == true ? Colors.green : Colors.grey),
            title: Text(d['name']),
            subtitle: Text('${d['online'] == true ? 'online' : 'offline · visto ${ago(d['lastSeenAt'])}'}'
                '${d['batteryLevel'] != null ? ' · 🔋 ${d['batteryLevel']}%${d['charging'] == true ? '⚡' : ''}' : ''}'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () async { await Navigator.push(context, MaterialPageRoute(builder: (_) => DeviceScreen(device: d))); load(); },
          ),
        Padding(
          padding: const EdgeInsets.all(8),
          child: OutlinedButton.icon(icon: const Icon(Icons.qr_code), label: const Text('Adicionar dispositivo'),
              onPressed: () async { await Navigator.push(context, MaterialPageRoute(builder: (_) => PairScreen(childId: c['id'], childName: c['name']))); load(); }),
        ),
      ]),
    );
  }
}
