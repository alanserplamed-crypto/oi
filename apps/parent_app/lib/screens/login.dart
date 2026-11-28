import 'package:flutter/material.dart';
import '../api.dart';
import '../util.dart';
import 'home.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final server = TextEditingController(text: api.server.isEmpty ? 'https://' : api.server);
  final email = TextEditingController();
  final pass = TextEditingController();
  final name = TextEditingController();
  bool registering = false, busy = false;

  Future<void> submit() async {
    final s = server.text.trim();
    if (!s.startsWith('https://') && !s.startsWith('http://')) return snack(context, 'Informe a URL do servidor');
    if (s.startsWith('http://')) snack(context, 'Atenção: conexão sem criptografia (use apenas em testes na rede local)');
    setState(() => busy = true);
    api.server = s;
    final ok = await guard(context, () async {
      registering ? await api.register(email.text.trim(), pass.text, name.text.trim()) : await api.login(email.text.trim(), pass.text);
      return true;
    });
    if (!mounted) return;
    setState(() => busy = false);
    if (ok == true) Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => const HomeScreen()));
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('parental-platform — Responsáveis')),
        body: ListView(padding: const EdgeInsets.all(24), children: [
          TextField(controller: server, decoration: const InputDecoration(labelText: 'Servidor'), keyboardType: TextInputType.url),
          if (registering) TextField(controller: name, decoration: const InputDecoration(labelText: 'Seu nome')),
          TextField(controller: email, decoration: const InputDecoration(labelText: 'E-mail'), keyboardType: TextInputType.emailAddress),
          TextField(controller: pass, decoration: InputDecoration(labelText: 'Senha', helperText: registering ? 'Mínimo de 10 caracteres' : null), obscureText: true),
          const SizedBox(height: 24),
          FilledButton(onPressed: busy ? null : submit, child: Text(registering ? 'Criar conta' : 'Entrar')),
          TextButton(onPressed: () => setState(() => registering = !registering), child: Text(registering ? 'Já tenho conta' : 'Criar uma conta')),
        ]),
      );
}
