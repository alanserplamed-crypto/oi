import 'dart:async';
import 'package:flutter/material.dart';
import 'package:qr_flutter/qr_flutter.dart';
import '../api.dart';
import '../realtime.dart';
import '../util.dart';

/// Shows a one-time pairing code + QR and waits for the device_paired realtime event.
class PairScreen extends StatefulWidget {
  final String childId, childName;
  const PairScreen({super.key, required this.childId, required this.childName});
  @override
  State<PairScreen> createState() => _PairScreenState();
}

class _PairScreenState extends State<PairScreen> {
  Map? code;
  Timer? timer;
  StreamSubscription? sub;
  String? pairedName;

  @override
  void initState() {
    super.initState();
    sub = realtime.events.listen((e) {
      if (e['kind'] == 'device_paired' && e['childId'] == widget.childId) setState(() => pairedName = e['name']);
    });
    generate();
    timer = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() { timer?.cancel(); sub?.cancel(); super.dispose(); }

  Future<void> generate() async {
    final r = await guard(context, () => api.post('${api.fam}/children/${widget.childId}/pairing-codes'));
    if (r != null && mounted) setState(() => code = r);
  }

  @override
  Widget build(BuildContext context) {
    final remaining = code == null ? Duration.zero : DateTime.parse(code!['expiresAt']).difference(DateTime.now());
    final c = code?['code'] as String?;
    return Scaffold(
      appBar: AppBar(title: Text('Vincular dispositivo de ${widget.childName}')),
      body: ListView(padding: const EdgeInsets.all(24), children: [
        if (pairedName != null) ...[
          const Icon(Icons.check_circle, color: Colors.green, size: 96),
          Text('"$pairedName" foi vinculado!', textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineSmall),
          const SizedBox(height: 16),
          FilledButton(onPressed: () => Navigator.pop(context), child: const Text('Concluir')),
        ] else if (c == null)
          const Center(child: CircularProgressIndicator())
        else ...[
          const Text('1. No dispositivo da criança, instale o app "parental-platform (supervisionado)".\n'
              '2. Abra o app, informe o servidor e digite o código abaixo (ou escaneie o QR).\n'
              '3. Revise e aceite o termo de supervisão exibido no próprio dispositivo.'),
          const SizedBox(height: 24),
          Center(child: QrImageView(data: code!['qr'], size: 220, backgroundColor: Colors.white)),
          const SizedBox(height: 16),
          SelectableText('${c.substring(0, 4)}-${c.substring(4)}', textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 40, fontWeight: FontWeight.bold, letterSpacing: 4, fontFamily: 'monospace')),
          Text(remaining.isNegative ? 'Código expirado' : 'Expira em ${remaining.inMinutes}:${(remaining.inSeconds % 60).toString().padLeft(2, '0')}', textAlign: TextAlign.center),
          Text('Servidor: ${api.server}', textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(height: 16),
          if (remaining.isNegative) FilledButton(onPressed: generate, child: const Text('Gerar novo código')),
          const SizedBox(height: 8),
          const Row(mainAxisAlignment: MainAxisAlignment.center, children: [SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)), SizedBox(width: 8), Text('Aguardando o dispositivo…')]),
        ],
      ]),
    );
  }
}
