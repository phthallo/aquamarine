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
          ? Narrow(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text('No workspace yet', style: Theme.of(context).textTheme.headlineSmall),
                  const SizedBox(height: 8),
                  Muted('Finish setting up at ${store.server}, then come back.', size: 15),
                ],
              ),
            )
          : ListView(
              children: [
                for (final account in store.accounts)
                  ListTile(
                    title: Text(account['name'] as String),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => store.chooseWorkspace(account['id'] as String),
                  ),
              ],
            ),
    );
  }
}
