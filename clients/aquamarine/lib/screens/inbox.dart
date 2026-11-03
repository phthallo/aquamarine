import 'package:flutter/material.dart';

import '../main.dart';
import 'shared.dart';
import 'task_tile.dart';

class InboxScreen extends StatelessWidget {
  const InboxScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final inbox = store.inbox;
    final planned = store.openTasks.where((t) => t['status'] == 'planned').toList();
    return Scaffold(
      appBar: AppBar(title: const Text('Inbox')),
      body: RefreshIndicator(
        onRefresh: store.refresh,
        child: ListView(
          padding: const EdgeInsets.only(bottom: 88),
          children: [
            if (inbox.isEmpty) const EmptyLine('Inbox is empty'),
            for (final t in inbox) TaskTile(task: t, showDue: true),
            if (planned.isNotEmpty) ...[
              const SectionTitle('Planned'),
              for (final t in planned) TaskTile(task: t, showDue: true),
            ],
          ],
        ),
      ),
    );
  }
}
