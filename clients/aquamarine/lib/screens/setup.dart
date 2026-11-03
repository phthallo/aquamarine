import 'package:flutter/material.dart';

import '../main.dart';
import 'shared.dart';

class SetupScreen extends StatefulWidget {
  const SetupScreen({super.key});

  @override
  State<SetupScreen> createState() => _SetupScreenState();
}

class _SetupScreenState extends State<SetupScreen> {
  final _controller = TextEditingController(text: 'https://');
  String? _error;

  Future<void> _save() async {
    final url = _controller.text.trim();
    final uri = Uri.tryParse(url);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      setState(() => _error = 'Enter the address of your Aquamarine server, starting with https://');
      return;
    }
    await StoreScope.of(context).setServer(url);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Narrow(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text('Aquamarine', style: Theme.of(context).textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.w600)),
            const SizedBox(height: 24),
            TextField(
              controller: _controller,
              keyboardType: TextInputType.url,
              autocorrect: false,
              autofocus: true,
              decoration: InputDecoration(labelText: 'Server', errorText: _error),
              onSubmitted: (_) => _save(),
            ),
            const SizedBox(height: 16),
            FilledButton(onPressed: _save, child: const Text('Continue')),
          ],
        ),
      ),
    );
  }
}
