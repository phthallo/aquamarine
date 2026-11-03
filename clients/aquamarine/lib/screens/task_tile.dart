import 'package:flutter/material.dart';

import '../format.dart';
import '../main.dart';
import '../store.dart';
import '../theme.dart';
import 'shared.dart';

/// One task row with a checkbox. Tapping the row opens the task sheet.
class TaskTile extends StatelessWidget {
  const TaskTile({super.key, required this.task, this.showTime = false, this.showDue = false});
  final Json task;
  final bool showTime;
  final bool showDue;

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final live = store.tasks[task['id']] ?? task;
    final done = live['status'] == 'done';
    final project = store.project(live['project_id'] as String?);
    final tags = (live['tags'] as List? ?? []).cast<String>();
    final minutes = live['duration_minutes'] as int?;
    final at = parseTime(live['scheduled_at']);
    final due = live['due_on'] as String?;
    final meta = [
      if (showDue && due != null) 'due $due',
      if (minutes != null && minutes > 0) fmtMinutes(minutes),
      if (project != null) project['name'] as String,
      for (final t in tags) '#$t',
    ];

    return ListTile(
      leading: SizedBox(
        width: showTime ? 110 : 40,
        child: Row(
          children: [
            Checkbox(
              value: done,
              onChanged: (v) => attempt(context, () => v == true ? store.completeTask(live['id'] as String) : store.reopenTask(live['id'] as String)),
              visualDensity: VisualDensity.compact,
            ),
            if (showTime)
              Flexible(
                child: Text(fmtTime(at, store.timeFormat),
                    maxLines: 1, overflow: TextOverflow.clip, style: TextStyle(color: context.tones.ink2, fontSize: 13)),
              ),
          ],
        ),
      ),
      title: Text(
        live['title'] as String,
        style: done ? TextStyle(color: context.tones.ink3, decoration: TextDecoration.lineThrough) : null,
      ),
      subtitle: meta.isEmpty
          ? null
          : Row(
              children: [
                if (project != null) ...[Dot(project['color'] as String?), const SizedBox(width: 6)],
                Expanded(child: Muted(meta.join(' · '))),
              ],
            ),
      trailing: (live['priority'] as int? ?? 0) >= 2 ? Icon(Icons.flag, size: 16, color: context.tones.warn) : null,
      onTap: () => showTaskSheet(context, live),
    );
  }
}

Future<void> showTaskSheet(BuildContext context, Json task) {
  return showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    builder: (_) => _TaskSheet(id: task['id'] as String),
  );
}

class _TaskSheet extends StatelessWidget {
  const _TaskSheet({required this.id});
  final String id;

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final task = store.tasks[id];
    if (task == null) return const SizedBox(height: 80);
    final done = task['status'] == 'done';
    final notes = task['notes'] as String?;
    final project = store.project(task['project_id'] as String?);
    final tomorrow = DateTime.now().add(const Duration(days: 1));
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(task['title'] as String, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
          if (project != null || task['due_on'] != null) ...[
            const SizedBox(height: 4),
            Muted([if (project != null) project['name'] as String, if (task['due_on'] != null) 'due ${task['due_on']}'].join(' · '), size: 14),
          ],
          if (notes != null && notes.isNotEmpty) ...[
            const SizedBox(height: 12),
            Text(notes),
          ],
          const SizedBox(height: 16),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(
                onPressed: () => _run(context, () => done ? store.reopenTask(id) : store.completeTask(id)),
                child: Text(done ? 'Reopen' : 'Done'),
              ),
              if (!done) ...[
                OutlinedButton(
                  onPressed: () => _run(context, () => store.updateTask(id, {'due_on': isoDate(DateTime.now())})),
                  child: const Text('Due today'),
                ),
                OutlinedButton(
                  onPressed: () => _run(context, () => store.updateTask(id, {'due_on': isoDate(tomorrow)})),
                  child: const Text('Tomorrow'),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _run(BuildContext context, Future<void> Function() action) async {
    final navigator = Navigator.of(context);
    if (await attempt(context, action) && navigator.canPop()) navigator.pop();
  }
}
