import 'package:flutter/material.dart';

import '../format.dart';
import '../main.dart';
import '../theme.dart';
import 'shared.dart';

/// Appearance choices save to the workspace, so the web app and every other
/// device pick them up too. Everything else is edited in the web settings.
class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final synced = store.syncedAt;
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(
        children: [
          const SectionTitle('Look'),
          _Choice(
            label: 'Theme',
            value: store.pref('theme', 'system'),
            options: const {'system': 'System', 'light': 'Light', 'dark': 'Dark'},
            onChanged: (v) => _save(context, {'theme': v}),
          ),
          _AccentRow(value: store.pref('accent', 'blue'), onChanged: (v) => _save(context, {'accent': v})),
          _Choice(
            label: 'Font',
            value: store.pref('font', 'sans'),
            options: const {'sans': 'Sans', 'serif': 'Serif', 'mono': 'Mono'},
            onChanged: (v) => _save(context, {'font': v}),
          ),
          _Choice(
            label: 'Density',
            value: store.pref('density', 'comfortable'),
            options: const {'comfortable': 'Comfortable', 'compact': 'Compact'},
            onChanged: (v) => _save(context, {'density': v}),
          ),
          _Choice(
            label: 'Time',
            value: store.timeFormat,
            options: const {'24h': '24-hour', '12h': '12-hour'},
            onChanged: (v) => _save(context, {'time_format': v}),
          ),
          _Choice(
            label: 'Start page',
            value: store.pref('start_page', 'today'),
            options: const {'today': 'Today', 'inbox': 'Inbox', 'routines': 'Routines', 'pages': 'Pages'},
            onChanged: (v) => _save(context, {'start_page': v}),
          ),
          const SectionTitle('Workspace'),
          ListTile(
            title: Text(store.workspaceName),
            subtitle: Muted(store.userName),
            trailing: store.accounts.length > 1
                ? PopupMenuButton<String>(
                    tooltip: 'Switch workspace',
                    icon: const Icon(Icons.swap_horiz),
                    onSelected: store.switchWorkspace,
                    itemBuilder: (_) => [
                      for (final a in store.accounts) PopupMenuItem(value: a['id'] as String, child: Text(a['name'] as String)),
                    ],
                  )
                : null,
          ),
          ListTile(
            title: const Text('Server'),
            subtitle: Muted(store.server ?? ''),
            trailing: TextButton(
              onPressed: () => _open(context, '${store.server}/${store.accountId}/settings'),
              child: const Text('All settings'),
            ),
          ),
          ListTile(
            title: const Text('Sync'),
            subtitle: Muted(synced == null ? 'Not yet' : 'Last synced ${fmtTime(synced, store.timeFormat)}'),
            trailing: TextButton(onPressed: store.syncing ? null : store.refresh, child: const Text('Sync now')),
          ),
          const SizedBox(height: 16),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: OutlinedButton(
              onPressed: () => _confirmSignOut(context),
              child: const Text('Sign out'),
            ),
          ),
          const SizedBox(height: 32),
        ],
      ),
    );
  }

  Future<void> _save(BuildContext context, Map<String, dynamic> prefs) =>
      attempt(context, () => StoreScope.of(context).updatePreferences(prefs));

  void _open(BuildContext context, String url) {
    // Opening a browser needs a plugin; show the address so it can be copied.
    showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Open in a browser'),
        content: SelectableText(url),
        actions: [TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Close'))],
      ),
    );
  }

  Future<void> _confirmSignOut(BuildContext context) async {
    final store = StoreScope.of(context);
    final yes = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Sign out of this device?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(dialogContext, true), child: const Text('Sign out')),
        ],
      ),
    );
    if (yes == true) await store.signOut();
  }
}

class _Choice extends StatelessWidget {
  const _Choice({required this.label, required this.value, required this.options, required this.onChanged});
  final String label;
  final String value;
  final Map<String, String> options;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      title: Text(label),
      trailing: DropdownButton<String>(
        value: options.containsKey(value) ? value : options.keys.first,
        underline: const SizedBox.shrink(),
        items: [for (final e in options.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
        onChanged: (v) => v == null ? null : onChanged(v),
      ),
    );
  }
}

class _AccentRow extends StatelessWidget {
  const _AccentRow({required this.value, required this.onChanged});
  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      title: const Text('Accent'),
      subtitle: Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Wrap(
          spacing: 8,
          children: [
            for (final e in accents.entries)
              Tooltip(
                message: e.key,
                child: InkWell(
                  borderRadius: BorderRadius.circular(22),
                  onTap: () => onChanged(e.key),
                  child: Container(
                    width: 44,
                    height: 44,
                    alignment: Alignment.center,
                    child: Container(
                      width: 28,
                      height: 28,
                      decoration: BoxDecoration(
                        color: e.value,
                        shape: BoxShape.circle,
                        border: e.key == value ? Border.all(color: Theme.of(context).colorScheme.onSurface, width: 3) : null,
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
