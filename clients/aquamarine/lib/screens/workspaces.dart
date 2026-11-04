import 'package:flutter/material.dart';

import '../main.dart';
import 'shared.dart';

/// Shown when a signed-in user has several workspaces, or none yet.
class WorkspacesScreen extends StatelessWidget {
  const WorkspacesScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Workspaces'), actions: [
        TextButton(onPressed: store.signOut, child: const Text('Sign out')),
      ]),
      body: store.accounts.isEmpty
          ? const Narrow(child: _NewWorkspace())
          : ListView(
              children: [
                for (final account in store.accounts)
                  ListTile(
                    title: Text(account['name'] as String),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => store.chooseWorkspace(account['id'] as String),
                  ),
                ListTile(
                  leading: const Icon(Icons.add),
                  title: const Text('New workspace'),
                  onTap: () => showDialog<void>(
                    context: context,
                    builder: (_) => const Dialog(child: Padding(padding: EdgeInsets.all(24), child: _NewWorkspace())),
                  ),
                ),
              ],
            ),
    );
  }
}

class _NewWorkspace extends StatefulWidget {
  const _NewWorkspace();

  @override
  State<_NewWorkspace> createState() => _NewWorkspaceState();
}

class _NewWorkspaceState extends State<_NewWorkspace> {
  final _name = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _create() async {
    final name = _name.text.trim();
    if (name.isEmpty) return;
    final store = StoreScope.of(context);
    final navigator = Navigator.of(context);
    setState(() => _busy = true);
    final ok = await attempt(context, () => store.createWorkspace(name));
    if (!mounted) return;
    setState(() => _busy = false);
    if (ok && navigator.canPop()) navigator.pop();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Text('New workspace', style: Theme.of(context).textTheme.headlineSmall),
        const SizedBox(height: 24),
        TextField(
          controller: _name,
          autofocus: true,
          textCapitalization: TextCapitalization.sentences,
          decoration: const InputDecoration(labelText: 'Name'),
          onSubmitted: (_) => _create(),
        ),
        const SizedBox(height: 16),
        FilledButton(onPressed: _busy ? null : _create, child: const Text('Create')),
      ],
    );
  }
}
