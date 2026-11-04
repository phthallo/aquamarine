import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../main.dart';
import '../store.dart';
import 'shared.dart';

enum _Step { start, github, email, code }

class SignInScreen extends StatefulWidget {
  const SignInScreen({super.key});

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  final _email = TextEditingController();
  final _code = TextEditingController();
  _Step _step = _Step.start;
  bool _busy = false;
  Json? _device;
  Timer? _poll;

  @override
  void dispose() {
    _poll?.cancel();
    _email.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _startGithub() async {
    final store = StoreScope.of(context);
    setState(() => _busy = true);
    await attempt(context, () async {
      final device = await store.githubDeviceCode();
      if (!mounted) return;
      setState(() {
        _device = device;
        _step = _Step.github;
      });
      final interval = Duration(seconds: (device['interval'] as num?)?.toInt() ?? 5);
      _poll = Timer.periodic(interval, (_) => _pollGithub());
    });
    if (mounted) setState(() => _busy = false);
  }

  /// Copies the code, then opens GitHub's device page in the browser.
  Future<void> _openGithub() async {
    final code = _device?['user_code'] as String? ?? '';
    final uri = Uri.tryParse(_device?['verification_uri'] as String? ?? '');
    await Clipboard.setData(ClipboardData(text: code));
    final opened = uri != null && await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!mounted) return;
    showNote(context, opened ? 'Code copied. Paste it on GitHub.' : 'Code copied. Open ${uri ?? 'GitHub'} in a browser.');
  }

  Future<void> _pollGithub() async {
    final store = StoreScope.of(context);
    final code = _device?['device_code'] as String?;
    if (code == null) return;
    try {
      if (await store.githubPoll(code)) _poll?.cancel();
    } catch (e) {
      _poll?.cancel();
      if (!mounted) return;
      showError(context, e);
      setState(() => _step = _Step.start);
    }
  }

  void _back() {
    _poll?.cancel();
    setState(() {
      _device = null;
      _step = switch (_step) {
        _Step.code => _Step.email,
        _ => _Step.start,
      };
    });
  }

  Future<void> _sendCode() async {
    final store = StoreScope.of(context);
    setState(() => _busy = true);
    final ok = await attempt(context, () => store.requestCode(_email.text.trim()));
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (ok) _step = _Step.code;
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
    final heading = Theme.of(context).textTheme.headlineSmall;
    return Scaffold(
      appBar: AppBar(
        leading: BackButton(onPressed: () => _step == _Step.start ? store.clearServer() : _back()),
      ),
      body: Narrow(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.center,
          children: switch (_step) {
            _Step.start => [
                Text('Sign in', style: heading),
                const SizedBox(height: 8),
                Muted(store.server ?? ''),
                const SizedBox(height: 24),
                FilledButton(onPressed: _busy ? null : _startGithub, child: const Text('Sign in with GitHub')),
                TextButton(onPressed: _busy ? null : () => setState(() => _step = _Step.email), child: const Text('Email me a code instead')),
              ],
            _Step.github => [
                Text('Approve on GitHub', style: heading),
                const SizedBox(height: 8),
                Muted('Enter this code at ${_device?['verification_uri']}.', size: 15),
                const SizedBox(height: 24),
                SelectableText(_device?['user_code'] as String? ?? '', style: const TextStyle(fontSize: 32, fontFamily: 'monospace', letterSpacing: 2)),
                const SizedBox(height: 16),
                FilledButton(onPressed: _openGithub, child: const Text('Copy code and open GitHub')),
                const SizedBox(height: 16),
                const Row(
                  children: [
                    SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                    SizedBox(width: 8),
                    Muted('Waiting for GitHub'),
                  ],
                ),
              ],
            _Step.email => [
                Text('Sign in by email', style: heading),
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
            _Step.code => [
                Text('Check your email', style: heading),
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
          },
        ),
      ),
    );
  }
}
