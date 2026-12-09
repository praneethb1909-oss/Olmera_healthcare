import 'package:material_ui/material_ui.dart';
import '../../app/theme.dart';
import '../../core/network/olmera_api_client.dart';
import '../../widgets/olmera_primitives.dart';

class AiAssistantScreen extends StatefulWidget {
  const AiAssistantScreen({super.key});

  @override
  State<AiAssistantScreen> createState() => _AiAssistantScreenState();
}

class _AiAssistantScreenState extends State<AiAssistantScreen> {
  final _ctrl = TextEditingController();
  final _api = OlmeraApiClient();
  String? _answer;
  bool _loading = false;

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  Future<void> _ask() async {
    final q = _ctrl.text.trim();
    if (q.isEmpty) return;
    setState(() => _loading = true);
    final res = await _api.askHelpAssistant(q);
    if (!mounted) return;
    setState(() {
      _loading = false;
      _answer = res.text?.isNotEmpty == true
          ? res.text
          : (res.error ??
              'Use the Doctors tab to book an appointment or Visits tab to reschedule.');
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Olmera AI Assistant')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const OlmeraEmergencyBanner(),
          const SizedBox(height: 12),
          OlmeraCard(
            borderColor: OlmeraColors.warningAmber,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Informational Support Only',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                        color: OlmeraColors.warningAmber,
                      ),
                ),
                const SizedBox(height: 4),
                Text(
                  'AI-generated information is provided for app navigation and informational support only. It must not replace professional medical diagnosis or treatment.',
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: _ctrl,
            minLines: 2,
            maxLines: 4,
            decoration: const InputDecoration(
              labelText: 'Ask Olmera Assistant',
              hintText: 'How do I upload a lab report or reschedule a visit?',
            ),
          ),
          const SizedBox(height: 12),
          OlmeraButton(
            label: _loading ? 'Checking...' : 'Ask Assistant',
            variant: OlmeraButtonVariant.accent,
            loading: _loading,
            onPressed: _ask,
          ),
          if (_answer != null) ...[
            const SizedBox(height: 16),
            OlmeraCard(
              child: Text(
                _answer!,
                style: Theme.of(context).textTheme.bodyLarge,
              ),
            ),
          ],
        ],
      ),
    );
  }
}
