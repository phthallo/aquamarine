import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../main.dart';
import '../store.dart';
import 'shared.dart';

enum _Step { probe, start, github, email, code }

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
  Duration _interval = const Duration(seconds: 6);

  @override
  void initState() {
    super.initState();
    final store = context.getInheritedWidgetOfExactType<StoreScope>()!.notifier!;
    if (store.signInKnown) {
      _step = _firstStep(store);
    } else {
      _step = _Step.probe;
      WidgetsBinding.instance.addPostFrameCallback((_) => _probe());
    }
  }

  /// With only emailed codes on offer there is nothing to choose.
  _Step _firstStep(Store store) => !store.githubSignIn && store.emailSignIn ? _Step.email : _Step.start;

  /// Asks the server which sign-in methods it offers.
  Future<void> _probe() async {
    final store = StoreScope.of(context);
    setState(() => _step = _Step.probe);
    final ok = await attempt(context, () => store.setServer(store.server!));
    if (!mounted) return;
    setState(() => _step = ok ? _firstStep(store) : _Step.start);
  }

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
      // One second over GitHub's minimum; a poll that lands early gets a
      // slow_down, after which the token is withheld until the gap grows.
      _interval = Duration(seconds: ((device['interval'] as num?)?.toInt() ?? 5) + 1);
      _poll = Timer(_interval, _pollGithub);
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
      final status = await store.githubPoll(code);
      if (status == 'done' || !mounted || _device == null) return;
      if (status == 'slow_down') _interval += const Duration(seconds: 5);
      _poll = Timer(_interval, _pollGithub);
    } catch (e) {
      _poll?.cancel();
      if (!mounted) return;
      showError(context, e);
      setState(() => _step = _Step.start);
    }
  }

  bool get _canGoBack => _step != _Step.start && _step != _Step.probe && !(_step == _Step.email && !_github);
  bool get _github => StoreScope.of(context).githubSignIn;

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
        leading: BackButton(onPressed: () => _canGoBack ? _back() : store.clearServer()),
      ),
      body: Narrow(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.center,
          children: switch (_step) {
            _Step.probe => [
                Text('Sign in', style: heading),
                const SizedBox(height: 8),
                Muted(store.server ?? ''),
                const SizedBox(height: 24),
                const Row(
                  children: [
                    SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                    SizedBox(width: 8),
                    Muted('Connecting'),
                  ],
                ),
              ],
            _Step.start => [
                Text('Sign in', style: heading),
                const SizedBox(height: 8),
                Muted(store.server ?? ''),
                const SizedBox(height: 24),
                if (store.githubSignIn)
                  FilledButton(onPressed: _busy ? null : _startGithub, child: const Text('Sign in with GitHub')),
                if (store.githubSignIn && store.emailSignIn)
                  TextButton(onPressed: _busy ? null : () => setState(() => _step = _Step.email), child: const Text('Email me a code instead')),
                if (!store.githubSignIn && !store.emailSignIn) ...[
                  Muted(store.signInKnown
                      ? 'This server has no sign-in method set up. Ask whoever runs it to add GitHub or outgoing email.'
                      : 'Could not reach the server.', size: 15),
                  const SizedBox(height: 16),
                  FilledButton(onPressed: _probe, child: const Text('Try again')),
                ],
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
