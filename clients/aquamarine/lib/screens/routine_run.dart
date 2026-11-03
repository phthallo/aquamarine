import 'dart:async';

import 'package:flutter/material.dart';

import '../format.dart';
import '../main.dart';
import '../store.dart';
import '../theme.dart';
import 'shared.dart';

/// Asks for a finish-by time, then opens the run. A routine already running
/// opens that run instead of starting a new one.
Future<void> startRoutine(BuildContext context, Json routine) async {
  final store = StoreScope.of(context);
  final id = routine['id'] as String;
  final predicted = routine['predicted_seconds'] as int? ?? 0;
  final now = TimeOfDay.now();
  final suggested = _parseFinishBy(routine['finish_by'] as String?) ??
      TimeOfDay.fromDateTime(DateTime.now().add(Duration(seconds: predicted)));

  final choice = await showDialog<_StartChoice>(
    context: context,
    builder: (dialogContext) => _StartDialog(name: routine['name'] as String, predicted: predicted, now: now, suggested: suggested),
  );
  if (choice == null || !context.mounted) return;

  String? finishBy;
  if (choice.finishBy != null) {
    final today = DateTime.now();
    final at = DateTime(today.year, today.month, today.day, choice.finishBy!.hour, choice.finishBy!.minute);
    finishBy = (at.isBefore(today) ? at.add(const Duration(days: 1)) : at).toUtc().toIso8601String();
  }
  await attempt(context, () async {
    final run = await store.api.startRun(id, finishBy: finishBy);
    if (!context.mounted) return;
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => RoutineRunScreen(routineId: id, initial: run)));
  });
}

TimeOfDay? _parseFinishBy(String? hhmm) {
  if (hhmm == null) return null;
  final parts = hhmm.split(':');
  if (parts.length != 2) return null;
  return TimeOfDay(hour: int.parse(parts[0]), minute: int.parse(parts[1]));
}

class _StartChoice {
  const _StartChoice(this.finishBy);
  final TimeOfDay? finishBy;
}

class _StartDialog extends StatefulWidget {
  const _StartDialog({required this.name, required this.predicted, required this.now, required this.suggested});
  final String name;
  final int predicted;
  final TimeOfDay now;
  final TimeOfDay suggested;

  @override
  State<_StartDialog> createState() => _StartDialogState();
}

class _StartDialogState extends State<_StartDialog> {
  late TimeOfDay _finishBy = widget.suggested;

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.name),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Muted('Takes about ${fmtSecondsShort(widget.predicted)}', size: 15),
          const SizedBox(height: 16),
          Row(
            children: [
              const Expanded(child: Text('Finish by')),
              OutlinedButton(
                onPressed: () async {
                  final picked = await showTimePicker(context: context, initialTime: _finishBy);
                  if (picked != null) setState(() => _finishBy = picked);
                },
                child: Text(_finishBy.format(context)),
              ),
            ],
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, const _StartChoice(null)), child: const Text('No target')),
        FilledButton(onPressed: () => Navigator.pop(context, _StartChoice(_finishBy)), child: const Text('Start')),
      ],
    );
  }
}

/// The running routine: one step at a time, a countdown learned from past
/// runs, and the predicted finish against the target.
class RoutineRunScreen extends StatefulWidget {
  const RoutineRunScreen({super.key, required this.routineId, required this.initial});
  final String routineId;
  final Json initial;

  @override
  State<RoutineRunScreen> createState() => _RoutineRunScreenState();
}

class _RoutineRunScreenState extends State<RoutineRunScreen> {
  late Json _run = widget.initial;
  late DateTime _fetchedAt = DateTime.now();
  Timer? _tick;
  bool _busy = false;

  String get _runId => _run['id'] as String;
  bool get _running => _run['status'] == 'running';
  List<Json> get _steps => (_run['steps'] as List).cast<Json>();
  Json? get _current {
    final id = _run['current_step_run_id'];
    return id == null ? null : _steps.where((s) => s['id'] == id).firstOrNull;
  }

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  Future<void> _act(Future<Json> Function() call) async {
    if (_busy) return;
    setState(() => _busy = true);
    final store = StoreScope.of(context);
    await attempt(context, () async {
      _run = await call();
      _fetchedAt = DateTime.now();
      unawaited(store.sync());
    });
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final api = store.api;
    final current = _current;
    if (!_running || current == null) return _Summary(run: _run, timeFormat: store.timeFormat);

    final sinceFetch = DateTime.now().difference(_fetchedAt).inSeconds;
    final elapsed = (current['elapsed_seconds'] as int? ?? 0) + sinceFetch;
    final predicted = current['predicted_seconds'] as int? ?? 0;
    final remaining = predicted - elapsed;
    final progress = predicted == 0 ? 0.0 : (elapsed / predicted).clamp(0.0, 1.0);
    final doneCount = _steps.where((s) => s['outcome'] != null).length;
    final remainingSteps = _steps.where((s) => s['outcome'] == null && s['id'] != current['id']).toList();
    final next = remainingSteps.firstOrNull;
    final restSeconds = remainingSteps.fold<int>(0, (sum, s) => sum + (s['predicted_seconds'] as int? ?? 0));
    final doneBy = DateTime.now().add(Duration(seconds: (remaining > 0 ? remaining : 0) + restSeconds));
    final target = parseTime(_run['target_finish_at']);
    final behind = target == null ? null : doneBy.difference(target).inMinutes;
    final tones = context.tones;

    return Scaffold(
      appBar: AppBar(
        title: Text('Step ${doneCount + 1} of ${_steps.length}'),
        actions: [
          TextButton(
            onPressed: _busy ? null : () => _confirmStop(context, api),
            child: const Text('Stop'),
          ),
        ],
      ),
      body: Narrow(
        maxWidth: 520,
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                for (final s in _steps)
                  Container(
                    width: 8,
                    height: 8,
                    margin: const EdgeInsets.symmetric(horizontal: 3),
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: s['outcome'] != null
                          ? Theme.of(context).colorScheme.primary
                          : s['id'] == current['id']
                              ? Theme.of(context).colorScheme.onSurface
                              : tones.line,
                    ),
                  ),
              ],
            ),
            const SizedBox(height: 24),
            if ((current['icon'] as String? ?? '').isNotEmpty)
              Text(current['icon'] as String, textAlign: TextAlign.center, style: const TextStyle(fontSize: 40)),
            const SizedBox(height: 8),
            Text(current['name'] as String, textAlign: TextAlign.center, style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w600)),
            const SizedBox(height: 12),
            Text(
              fmtClock(remaining),
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 56,
                fontWeight: FontWeight.w600,
                fontFeatures: const [FontFeature.tabularFigures()],
                color: remaining < 0 ? tones.warn : null,
              ),
            ),
            const SizedBox(height: 8),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(value: progress, minHeight: 6, backgroundColor: tones.line),
            ),
            const SizedBox(height: 12),
            Text(
              [
                'Done by ${fmtTime(doneBy, store.timeFormat)}',
                if (target != null && behind != null)
                  behind > 0 ? '$behind min late for ${fmtTime(target, store.timeFormat)}' : 'on time for ${fmtTime(target, store.timeFormat)}',
              ].join(', '),
              textAlign: TextAlign.center,
              style: TextStyle(color: behind != null && behind > 0 ? tones.warn : tones.ink2),
            ),
            const SizedBox(height: 24),
            FilledButton(
              onPressed: _busy ? null : () => _act(() => api.advanceRun(widget.routineId, _runId, 'done')),
              style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(56), textStyle: const TextStyle(fontSize: 18)),
              child: const Text('Done'),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: _busy ? null : () => _act(() => api.advanceRun(widget.routineId, _runId, 'skipped')),
                    child: const Text('Skip'),
                  ),
                ),
                if (remainingSteps.isNotEmpty) ...[
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _busy ? null : () => _act(() => api.deferRun(widget.routineId, _runId)),
                      child: const Text('Later'),
                    ),
                  ),
                ],
              ],
            ),
            if (next != null) ...[
              const SizedBox(height: 16),
              Text('Next: ${next['icon'] ?? ''} ${next['name']}, ${fmtSecondsShort(next['predicted_seconds'] as int? ?? 0)}',
                  textAlign: TextAlign.center, style: TextStyle(color: tones.ink2)),
            ],
          ],
        ),
      ),
    );
  }

  Future<void> _confirmStop(BuildContext context, dynamic api) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Stop this run?'),
        content: const Text('Finished steps still count.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Keep going')),
          FilledButton(onPressed: () => Navigator.pop(dialogContext, true), child: const Text('Stop')),
        ],
      ),
    );
    if (yes == true) await _act(() => api.abandonRun(widget.routineId, _runId) as Future<Json>);
  }
}

class _Summary extends StatelessWidget {
  const _Summary({required this.run, required this.timeFormat});
  final Json run;
  final String timeFormat;

  @override
  Widget build(BuildContext context) {
    final steps = (run['steps'] as List).cast<Json>();
    final started = parseTime(run['started_at']);
    final finished = parseTime(run['finished_at']);
    final target = parseTime(run['target_finish_at']);
    final actual = started != null && finished != null ? finished.difference(started).inSeconds : 0;
    final planned = steps.fold<int>(0, (sum, s) => sum + (s['predicted_seconds'] as int? ?? 0));
    final diff = target != null && finished != null ? finished.difference(target).inMinutes : null;
    final tones = context.tones;
    return Scaffold(
      appBar: AppBar(title: Text(run['status'] == 'finished' ? 'Finished' : 'Stopped')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                children: [
                  _row('Took', fmtSecondsShort(actual)),
                  _row('Planned', fmtSecondsShort(planned)),
                  if (diff != null)
                    _row('Target ${fmtTime(target, timeFormat)}',
                        diff > 0 ? '$diff min late' : diff < 0 ? '${-diff} min early' : 'on time',
                        color: diff > 0 ? tones.warn : tones.ok),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),
          for (final s in steps)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Text(s['icon'] as String? ?? '', style: const TextStyle(fontSize: 20)),
              title: Text('${s['name']}${s['outcome'] == 'skipped' ? ' (skipped)' : ''}'),
              trailing: Muted(_actual(s)),
            ),
          const SizedBox(height: 16),
          FilledButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Back to today')),
        ],
      ),
    );
  }

  String _actual(Json step) {
    final a = parseTime(step['started_at']);
    final b = parseTime(step['ended_at']);
    return a != null && b != null ? fmtSecondsShort(b.difference(a).inSeconds) : '';
  }

  Widget _row(String label, String value, {Color? color}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [Text(label), Text(value, style: TextStyle(fontWeight: FontWeight.w600, color: color))],
        ),
      );
}
