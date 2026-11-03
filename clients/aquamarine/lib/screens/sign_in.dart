import 'package:flutter/material.dart';

import '../main.dart';
import 'shared.dart';

class SignInScreen extends StatefulWidget {
  const SignInScreen({super.key});

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  final _email = TextEditingController();
  final _code = TextEditingController();
  bool _sent = false;
  bool _busy = false;

  Future<void> _sendCode() async {
    final store = StoreScope.of(context);
    setState(() => _busy = true);
    final ok = await attempt(context, () => store.requestCode(_email.text.trim()));
    if (!mounted) return;
    setState(() {
      _busy = false;
      _sent = ok;
    });
  }

  Future<void> _redeem() async {
    final store = StoreScope.of(context);
    setState(() => _busy = true);
    await attempt(context, () => store.redeemCode(_code.text.trim()));
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    return Scaffold(
      appBar: AppBar(
        leading: BackButton(onPressed: () => _sent ? setState(() => _sent = false) : store.clearServer()),
      ),
      body: Narrow(
        child: _sent
            ? Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text('Check your email', style: Theme.of(context).textTheme.headlineSmall),
                  const SizedBox(height: 8),
                  Muted('Enter the code sent to ${_email.text.trim()}.', size: 15),
                  const SizedBox(height: 24),
                  TextField(
                    controller: _code,
                    autofocus: true,
                    autocorrect: false,
                    textCapitalization: TextCapitalization.characters,
                    decoration: const InputDecoration(labelText: 'Code'),
                    onSubmitted: (_) => _redeem(),
                  ),
                  const SizedBox(height: 16),
                  FilledButton(onPressed: _busy ? null : _redeem, child: const Text('Sign in')),
                  TextButton(onPressed: _busy ? null : _sendCode, child: const Text('Send a new code')),
                ],
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text('Sign in', style: Theme.of(context).textTheme.headlineSmall),
                  const SizedBox(height: 8),
                  Muted(store.server ?? ''),
                  const SizedBox(height: 24),
                  TextField(
                    controller: _email,
                    autofocus: true,
                    keyboardType: TextInputType.emailAddress,
                    autocorrect: false,
                    autofillHints: const [AutofillHints.email],
                    decoration: const InputDecoration(labelText: 'Email'),
                    onSubmitted: (_) => _sendCode(),
                  ),
                  const SizedBox(height: 16),
                  FilledButton(onPressed: _busy ? null : _sendCode, child: const Text('Email me a code')),
                ],
              ),
      ),
    );
  }
}
