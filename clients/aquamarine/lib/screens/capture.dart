import 'package:flutter/material.dart';

import '../main.dart';
import 'shared.dart';

/// Quick capture. The server parses durations, dates and project keywords
/// out of the text, the same as the web capture box.
Future<void> showCapture(BuildContext context, {String? initialText}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (sheetContext) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(sheetContext).bottom),
      child: _CaptureForm(initialText: initialText),
    ),
  );
}

class _CaptureForm extends StatefulWidget {
  const _CaptureForm({this.initialText});
  final String? initialText;

  @override
  State<_CaptureForm> createState() => _CaptureFormState();
}

class _CaptureFormState extends State<_CaptureForm> {
  late final _controller = TextEditingController(text: widget.initialText);
  bool _busy = false;

  Future<void> _save() async {
    final text = _controller.text.trim();
    if (text.isEmpty) return;
    final store = StoreScope.of(context);
    final navigator = Navigator.of(context);
    setState(() => _busy = true);
    final ok = await attempt(context, () => store.capture(text));
    if (!mounted) return;
    setState(() => _busy = false);
    if (ok) navigator.pop();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            controller: _controller,
            autofocus: true,
            minLines: 1,
            maxLines: 4,
            textInputAction: TextInputAction.done,
            decoration: const InputDecoration(labelText: 'Capture', hintText: 'Call the dentist tomorrow 15m #home'),
            onSubmitted: (_) => _save(),
          ),
          const SizedBox(height: 12),
          FilledButton(onPressed: _busy ? null : _save, child: const Text('Add to inbox')),
        ],
      ),
    );
  }
}
