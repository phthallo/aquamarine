import 'package:flutter/material.dart';

import '../format.dart';
import '../main.dart';
import '../store.dart';
import 'routine_run.dart';
import 'shared.dart';

class RoutinesScreen extends StatelessWidget {
  const RoutinesScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final routines = store.routineList;
    return Scaffold(
      appBar: AppBar(title: const Text('Routines')),
      body: RefreshIndicator(
        onRefresh: store.refresh,
        child: ListView(
          padding: const EdgeInsets.only(bottom: 88),
          children: [
            if (routines.isEmpty) const EmptyLine('No routines yet'),
            for (final r in routines) _RoutineTile(routine: r),
          ],
        ),
      ),
    );
  }
}

class _RoutineTile extends StatelessWidget {
  const _RoutineTile({required this.routine});
  final Json routine;

  @override
  Widget build(BuildContext context) {
    final steps = (routine['steps'] as List? ?? []).cast<Json>();
    final predicted = routine['predicted_seconds'] as int? ?? 0;
    final days = (routine['days'] as List? ?? []).cast<String>();
    final finishBy = routine['finish_by'] as String?;
    final when = days.length == 7 ? 'every day' : days.map((d) => d.substring(0, 3)).join(' ');
    return ListTile(
      leading: Text(routine['icon'] as String? ?? '', style: const TextStyle(fontSize: 22)),
      title: Text(routine['name'] as String),
      subtitle: Muted([
        '${steps.length} steps',
        fmtSecondsShort(predicted),
        when,
        if (finishBy != null) 'by $finishBy',
      ].join(' · ')),
      trailing: FilledButton.tonal(onPressed: () => startRoutine(context, routine), child: const Text('Start')),
    );
  }
}
