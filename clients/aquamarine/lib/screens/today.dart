import 'package:flutter/material.dart';

import '../format.dart';
import '../main.dart';
import '../store.dart';
import '../theme.dart';
import 'routine_run.dart';
import 'shared.dart';
import 'task_tile.dart';

class TodayScreen extends StatelessWidget {
  const TodayScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final today = store.today;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Today'),
        actions: [
          Padding(padding: const EdgeInsets.only(right: 16), child: Center(child: Muted(fmtDate(DateTime.now())))),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: store.refresh,
        child: today == null
            ? ListView(children: [
                if (store.error != null) _ErrorLine(store.error!) else const EmptyLine('Loading your day'),
              ])
            : _TodayList(today: today),
      ),
    );
  }
}

class _TodayList extends StatelessWidget {
  const _TodayList({required this.today});
  final Json today;

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final scheduled = (today['scheduled'] as List).cast<Json>();
    final events = (today['events'] as List).cast<Json>();
    final due = (today['due'] as List).cast<Json>();
    final overdue = (today['overdue'] as List).cast<Json>();
    final routines = (today['routines'] as List).cast<Json>();
    final next = today['next_task'] as Json?;
    final timeline = [
      for (final t in scheduled) (at: parseTime(t['scheduled_at'])!, task: t, event: null),
      for (final e in events)
        if (e['task_id'] == null) (at: parseTime(e['starts_at'])!, task: null, event: e),
    ]..sort((a, b) => a.at.compareTo(b.at));

    return ListView(
      padding: const EdgeInsets.only(bottom: 88),
      children: [
        if (store.error != null) _ErrorLine(store.error!),
        if (next != null) _NextCard(task: next),
        if (routines.isNotEmpty) ...[
          const SectionTitle('Routines'),
          for (final r in routines) _RoutineRow(routine: r),
        ],
        const SectionTitle('Plan'),
        if (timeline.isEmpty) const EmptyLine('Nothing scheduled'),
        for (final item in timeline)
          item.task != null ? TaskTile(task: item.task!, showTime: true) : _EventRow(event: item.event!),
        if (due.isNotEmpty) ...[
          const SectionTitle('Due today'),
          for (final t in due) TaskTile(task: t),
        ],
        if (overdue.isNotEmpty) ...[
          const SectionTitle('Overdue'),
          for (final t in overdue) TaskTile(task: t, showDue: true),
        ],
      ],
    );
  }
}

class _NextCard extends StatelessWidget {
  const _NextCard({required this.task});
  final Json task;

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final at = parseTime(task['scheduled_at']);
    final minutes = task['duration_minutes'] as int?;
    final when = [
      if (at != null) fmtTime(at, store.timeFormat) else 'unscheduled',
      if (minutes != null) fmtMinutes(minutes),
    ].join(', ');
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Muted('Next'),
              const SizedBox(height: 4),
              Text(task['title'] as String, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
              const SizedBox(height: 4),
              Row(
                children: [
                  Expanded(child: Muted(when)),
                  FilledButton(
                    onPressed: () => attempt(context, () => store.completeTask(task['id'] as String)),
                    child: const Text('Done'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RoutineRow extends StatelessWidget {
  const _RoutineRow({required this.routine});
  final Json routine;

  @override
  Widget build(BuildContext context) {
    final predicted = routine['predicted_seconds'] as int? ?? 0;
    final finishBy = routine['finish_by'] as String?;
    return ListTile(
      leading: Text(routine['icon'] as String? ?? '', style: const TextStyle(fontSize: 22)),
      title: Text(routine['name'] as String),
      subtitle: Muted([fmtSecondsShort(predicted), if (finishBy != null) 'by $finishBy'].join(', ')),
      trailing: FilledButton.tonal(
        onPressed: () => startRoutine(context, routine),
        child: const Text('Start'),
      ),
    );
  }
}

class _EventRow extends StatelessWidget {
  const _EventRow({required this.event});
  final Json event;

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final starts = parseTime(event['starts_at']);
    final ends = parseTime(event['ends_at']);
    final allDay = event['all_day'] == true;
    return ListTile(
      leading: SizedBox(
        width: 56,
        child: Text(allDay ? 'all day' : fmtTime(starts, store.timeFormat), style: TextStyle(color: context.tones.ink2, fontSize: 13)),
      ),
      title: Text(event['title'] as String),
      subtitle: allDay || ends == null ? null : Muted('until ${fmtTime(ends, store.timeFormat)}'),
      trailing: Icon(Icons.event, color: context.tones.ink3, size: 18),
    );
  }
}

class _ErrorLine extends StatelessWidget {
  const _ErrorLine(this.message);
  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surfaceContainerHigh,
        borderRadius: BorderRadius.circular(6),
      ),
      child: Row(
        children: [
          Icon(Icons.cloud_off, size: 18, color: context.tones.ink2),
          const SizedBox(width: 8),
          Expanded(child: Text(message, style: TextStyle(color: context.tones.ink2, fontSize: 13))),
        ],
      ),
    );
  }
}
