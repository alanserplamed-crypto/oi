import 'package:flutter/material.dart';
import '../api.dart';
import '../util.dart';

const _dayNames = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];

class RulesScreen extends StatefulWidget {
  final String childId, childName;
  final List devices;
  const RulesScreen({super.key, required this.childId, required this.childName, required this.devices});
  @override
  State<RulesScreen> createState() => _RulesScreenState();
}

class _RulesScreenState extends State<RulesScreen> {
  Map<String, dynamic>? rules;
  int version = 0;
  bool dirty = false;
  List geofences = [];
  Map<String, String> knownApps = {}; // appId -> label (from today's usage)
  String get base => '${api.fam}/children/${widget.childId}';

  @override
  void initState() { super.initState(); load(); }

  Future<void> load() async {
    final r = await guard(context, () => api.get('$base/policy'));
    if (!mounted) return;
    final g = await guard(context, () => api.get('$base/geofences'));
    for (final d in widget.devices) {
      if (!mounted) return;
      final u = await guard(context, () => api.get('${api.fam}/devices/${d['id']}/usage?day=${today()}'));
      for (final a in (u?['apps'] as List? ?? [])) { knownApps[a['appId']] = a['appLabel'] ?? a['appId']; }
    }
    if (!mounted || r == null) return;
    setState(() { rules = Map<String, dynamic>.from(r['rules']); version = r['version']; geofences = g?['geofences'] ?? []; dirty = false; });
  }

  void edit(void Function(Map<String, dynamic> r) f) => setState(() { f(rules!); dirty = true; });

  Future<void> save() async {
    final r = await guard(context, () => api.put('$base/policy', {'rules': rules, 'baseVersion': version}));
    if (r == null || !mounted) return load();
    setState(() { version = r['version']; rules = Map<String, dynamic>.from(r['rules']); dirty = false; });
    snack(context, 'Regras salvas (v$version) e enviadas aos dispositivos');
  }

  List<String> _list(String k) => List<String>.from(rules![k] ?? []);

  Future<String?> pickApp(String title) async {
    final c = TextEditingController();
    return showDialog<String>(context: context, builder: (ctx) => AlertDialog(
          title: Text(title),
          content: SizedBox(width: 400, child: ListView(shrinkWrap: true, children: [
            TextField(controller: c, decoration: const InputDecoration(labelText: 'ID do app (ex.: com.roblox.client ou jogo.exe)')),
            if (knownApps.isNotEmpty) const Padding(padding: EdgeInsets.only(top: 12), child: Text('Usados hoje:')),
            for (final e in knownApps.entries) ListTile(dense: true, title: Text(e.value), subtitle: Text(e.key), onTap: () => Navigator.pop(ctx, e.key)),
          ])),
          actions: [FilledButton(onPressed: () => Navigator.pop(ctx, c.text.trim()), child: const Text('Adicionar'))],
        ));
  }

  Future<String?> pickTime(String hhmm) async {
    final t = await showTimePicker(context: context, initialTime: TimeOfDay(hour: int.parse(hhmm.substring(0, 2)), minute: int.parse(hhmm.substring(3))));
    return t == null ? null : '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final r = rules;
    return Scaffold(
      appBar: AppBar(title: Text('Regras de ${widget.childName}'), actions: [if (dirty) TextButton(onPressed: save, child: const Text('SALVAR'))]),
      body: r == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.all(12), children: [
              SwitchListTile(title: const Text('Pausar todos os dispositivos'), subtitle: const Text('Bloqueia tudo, exceto telefone e apps essenciais'),
                  value: r['locked'] == true, onChanged: (v) => edit((r) => r['locked'] = v)),
              const Divider(),
              SwitchListTile(title: const Text('Limite diário de tempo de tela'), value: r['dailyLimitMinutes'] != null,
                  onChanged: (v) => edit((r) => r['dailyLimitMinutes'] = v ? 120 : null)),
              if (r['dailyLimitMinutes'] != null)
                ListTile(title: Text('${r['dailyLimitMinutes']} minutos por dia'), subtitle: Slider(min: 0, max: 600, divisions: 40,
                    value: (r['dailyLimitMinutes'] as int).toDouble().clamp(0, 600), onChanged: (v) => edit((r) => r['dailyLimitMinutes'] = v.round()))),
              const Divider(),
              _header('Apps bloqueados', () async { final a = await pickApp('Bloquear app'); if (a != null && a.isNotEmpty) edit((r) => r['blockedApps'] = {..._list('blockedApps'), a}.toList()); }),
              for (final a in _list('blockedApps'))
                ListTile(dense: true, title: Text(knownApps[a] ?? a), subtitle: Text(a), trailing: IconButton(icon: const Icon(Icons.delete), onPressed: () => edit((r) => r['blockedApps'] = _list('blockedApps')..remove(a)))),
              _header('Limites por app', () async {
                final a = await pickApp('Limitar app');
                if (a != null && a.isNotEmpty) edit((r) => r['appLimits'] = [...(r['appLimits'] as List).where((l) => l['appId'] != a), {'appId': a, 'minutesPerDay': 30}]);
              }),
              for (final l in r['appLimits'] as List)
                ListTile(dense: true, title: Text('${knownApps[l['appId']] ?? l['appId']}: ${l['minutesPerDay']} min/dia'),
                    subtitle: Slider(min: 0, max: 300, divisions: 30, value: (l['minutesPerDay'] as int).toDouble().clamp(0, 300), onChanged: (v) => edit((_) => l['minutesPerDay'] = v.round())),
                    trailing: IconButton(icon: const Icon(Icons.delete), onPressed: () => edit((r) => (r['appLimits'] as List).remove(l)))),
              const Divider(),
              _header('Horários (sono, estudo…)', null),
              Wrap(spacing: 8, children: [
                ActionChip(label: const Text('+ Sono 21:30–07:00'), onPressed: () => edit((r) => (r['schedules'] as List).add({'id': 's${DateTime.now().millisecondsSinceEpoch}', 'name': 'Sono', 'kind': 'sleep', 'days': [0, 1, 2, 3, 4, 5, 6], 'start': '21:30', 'end': '07:00', 'allowedApps': [], 'enabled': true}))),
                ActionChip(label: const Text('+ Estudo 14:00–17:00 (seg–sex)'), onPressed: () => edit((r) => (r['schedules'] as List).add({'id': 's${DateTime.now().millisecondsSinceEpoch}', 'name': 'Estudo', 'kind': 'study', 'days': [1, 2, 3, 4, 5], 'start': '14:00', 'end': '17:00', 'allowedApps': [], 'enabled': true}))),
              ]),
              for (final s in r['schedules'] as List) _scheduleCard(s),
              const Divider(),
              SwitchListTile(title: const Text('Compartilhar localização'), subtitle: Text('A cada ${r['location']['intervalMinutes']} min (menor intervalo = mais bateria)'),
                  value: r['location']['enabled'] == true, onChanged: (v) => edit((r) => r['location']['enabled'] = v)),
              if (r['location']['enabled'] == true)
                Slider(min: 5, max: 60, divisions: 11, label: '${r['location']['intervalMinutes']} min', value: (r['location']['intervalMinutes'] as int).toDouble().clamp(5, 60),
                    onChanged: (v) => edit((r) => r['location']['intervalMinutes'] = v.round())),
              _header('Cercas geográficas', addGeofence),
              for (final g in geofences)
                ListTile(dense: true, leading: const Icon(Icons.fence), title: Text(g['name']), subtitle: Text('raio ${g['radiusM']} m · ${g['lat'].toStringAsFixed(5)}, ${g['lng'].toStringAsFixed(5)}'),
                    trailing: IconButton(icon: const Icon(Icons.delete), onPressed: () async { await guard(context, () => api.delete('$base/geofences/${g['id']}')); load(); })),
              const Divider(),
              _header('Sites bloqueados (Windows; Android em desenvolvimento)', () async {
                final c = TextEditingController();
                final dmn = await showDialog<String>(context: context, builder: (ctx) => AlertDialog(title: const Text('Bloquear domínio'),
                    content: TextField(controller: c, decoration: const InputDecoration(hintText: 'exemplo.com')), actions: [FilledButton(onPressed: () => Navigator.pop(ctx, c.text.trim().toLowerCase()), child: const Text('Adicionar'))]));
                if (dmn != null && dmn.isNotEmpty) edit((r) => r['web']['blockedDomains'] = {...List<String>.from(r['web']['blockedDomains']), dmn}.toList());
              }),
              for (final dmn in List<String>.from(r['web']['blockedDomains']))
                ListTile(dense: true, title: Text(dmn), trailing: IconButton(icon: const Icon(Icons.delete), onPressed: () => edit((r) => (r['web']['blockedDomains'] as List).remove(dmn)))),
              const SizedBox(height: 24),
              if (dirty) FilledButton(onPressed: save, child: const Text('Salvar e enviar aos dispositivos')),
              const SizedBox(height: 48),
            ]),
    );
  }

  Widget _header(String t, VoidCallback? onAdd) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 8, 0),
        child: Row(children: [Expanded(child: Text(t, style: Theme.of(context).textTheme.titleMedium)), if (onAdd != null) IconButton(icon: const Icon(Icons.add), onPressed: onAdd)]),
      );

  Widget _scheduleCard(Map s) => Card(
        child: Column(children: [
          SwitchListTile(title: Text('${s['name']}  ${s['start']}–${s['end']}'), value: s['enabled'] == true, onChanged: (v) => edit((_) => s['enabled'] = v),
              secondary: IconButton(icon: const Icon(Icons.delete), onPressed: () => edit((r) => (r['schedules'] as List).remove(s)))),
          Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            TextButton(onPressed: () async { final t = await pickTime(s['start']); if (t != null) edit((_) => s['start'] = t); }, child: Text('Início ${s['start']}')),
            TextButton(onPressed: () async { final t = await pickTime(s['end']); if (t != null) edit((_) => s['end'] = t); }, child: Text('Fim ${s['end']}')),
          ]),
          Wrap(spacing: 4, children: [
            for (var i = 0; i < 7; i++)
              FilterChip(label: Text(_dayNames[i]), selected: (s['days'] as List).contains(i), onSelected: (v) => edit((_) {
                    final days = List<int>.from(s['days']);
                    v ? days.add(i) : days.remove(i);
                    if (days.isNotEmpty) s['days'] = (days..sort());
                  })),
          ]),
        ]),
      );

  Future<void> addGeofence() async {
    // Default center: last known location of any of the child's devices.
    double? lat, lng;
    for (final d in widget.devices) {
      final r = await guard(context, () => api.get('${api.fam}/devices/${d['id']}/locations?limit=1'));
      final l = (r?['locations'] as List?)?.firstOrNull;
      if (l != null) { lat = l['lat']; lng = l['lng']; break; }
    }
    if (!mounted) return;
    final name = TextEditingController(text: 'Casa'), la = TextEditingController(text: lat?.toString() ?? ''), ln = TextEditingController(text: lng?.toString() ?? ''), rad = TextEditingController(text: '200');
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
          title: const Text('Nova cerca'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            TextField(controller: name, decoration: const InputDecoration(labelText: 'Nome (Casa, Escola…)')),
            TextField(controller: la, decoration: const InputDecoration(labelText: 'Latitude'), keyboardType: const TextInputType.numberWithOptions(decimal: true, signed: true)),
            TextField(controller: ln, decoration: const InputDecoration(labelText: 'Longitude'), keyboardType: const TextInputType.numberWithOptions(decimal: true, signed: true)),
            TextField(controller: rad, decoration: const InputDecoration(labelText: 'Raio (m, 50–50000)'), keyboardType: TextInputType.number),
            if (lat != null) const Text('Preenchido com a última localização do dispositivo.', style: TextStyle(fontSize: 12)),
          ]),
          actions: [FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Criar'))],
        ));
    if (ok != true || !mounted) return;
    await guard(context, () => api.post('$base/geofences', {'name': name.text.trim(), 'lat': double.parse(la.text), 'lng': double.parse(ln.text), 'radiusM': int.parse(rad.text)}));
    load();
  }
}
