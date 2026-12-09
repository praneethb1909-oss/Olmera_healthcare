import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../app/theme.dart';
import '../../models/user_session.dart';
import '../../widgets/olmera_primitives.dart';
import 'auth_provider.dart';

class SignInScreen extends ConsumerStatefulWidget {
  const SignInScreen({super.key});

  @override
  ConsumerState<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends ConsumerState<SignInScreen> {
  final _nameCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  final _phoneCtrl = TextEditingController();
  final _passwordCtrl = TextEditingController();
  final _otpCtrl = TextEditingController();

  UserRole _selectedRole = UserRole.patient;
  bool _isRegister = false;
  bool _otpStep = false;
  bool _submitting = false;
  String? _error;

  @override
  void dispose() {
    _nameCtrl.dispose();
    _emailCtrl.dispose();
    _phoneCtrl.dispose();
    _passwordCtrl.dispose();
    _otpCtrl.dispose();
    super.dispose();
  }

  void _requestOtp() {
    setState(() => _error = null);
    if (_emailCtrl.text.trim().isEmpty || _passwordCtrl.text.isEmpty) {
      setState(() => _error = 'Enter your email and password first.');
      return;
    }
    if (_isRegister && _nameCtrl.text.trim().isEmpty) {
      setState(() => _error = 'Enter your full name to register.');
      return;
    }
    setState(() => _otpStep = true);
  }

  Future<void> _completeAuth() async {
    setState(() => _error = null);
    if (_otpCtrl.text.trim().length != 6) {
      setState(() => _error = 'Enter the 6-digit verification code.');
      return;
    }
    setState(() => _submitting = true);
    final res = await ref.read(authProvider.notifier).signIn(
          email: _emailCtrl.text,
          password: _passwordCtrl.text,
          role: _selectedRole,
          phone: _phoneCtrl.text,
          displayName: _isRegister ? _nameCtrl.text : null,
          isRegistration: _isRegister,
        );
    if (!mounted) return;
    setState(() => _submitting = false);
    if (!res.success) {
      setState(() => _error = res.error ?? 'Unable to sign in.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final textTheme = Theme.of(context).textTheme;
    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const OlmeraLogoMark(size: 32),
                  const SizedBox(width: 12),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Olmera Healthcare', style: textTheme.titleLarge),
                      Text(
                        'Care, quietly connected.',
                        style: textTheme.bodyMedium,
                      ),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: 16),
              const OlmeraEmergencyBanner(),
              const SizedBox(height: 20),
              Text(
                _isRegister ? 'Create Patient Account' : 'Sign In',
                style: textTheme.headlineMedium,
              ),
              const SizedBox(height: 6),
              Text(
                'Select your Olmera Healthcare role to continue.',
                style: textTheme.bodyMedium,
              ),
              const SizedBox(height: 14),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: UserRole.values.map((r) {
                  final selected = _selectedRole == r;
                  return ChoiceChip(
                    label: Text(r.label),
                    selected: selected,
                    onSelected: (_) {
                      setState(() {
                        _selectedRole = r;
                        if (r != UserRole.patient) _isRegister = false;
                      });
                    },
                    selectedColor: Theme.of(context).colorScheme.primary,
                    labelStyle: TextStyle(
                      color: selected
                          ? Colors.white
                          : Theme.of(context).colorScheme.onSurface,
                      fontWeight: FontWeight.w600,
                    ),
                  );
                }).toList(),
              ),
              const SizedBox(height: 16),
              OlmeraCard(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (!_otpStep) ...[
                      if (_isRegister) ...[
                        TextField(
                          controller: _nameCtrl,
                          decoration: const InputDecoration(
                            labelText: 'Full Name',
                            hintText: 'Praneeth Burada',
                          ),
                        ),
                        const SizedBox(height: 12),
                      ],
                      TextField(
                        controller: _emailCtrl,
                        keyboardType: TextInputType.emailAddress,
                        autocorrect: false,
                        decoration: const InputDecoration(
                          labelText: 'Email Address',
                          hintText: 'name@olmerahealthcare.com',
                        ),
                      ),
                      const SizedBox(height: 12),
                      IndianPhoneField(controller: _phoneCtrl),
                      const SizedBox(height: 12),
                      TextField(
                        controller: _passwordCtrl,
                        obscureText: true,
                        decoration: const InputDecoration(
                          labelText: 'Password',
                        ),
                      ),
                      const SizedBox(height: 16),
                      OlmeraButton(
                        label: _isRegister
                            ? 'Continue to Verification'
                            : 'Request Verification Code',
                        variant: OlmeraButtonVariant.accent,
                        onPressed: _requestOtp,
                      ),
                    ] else ...[
                      Text(
                        'Enter 6-Digit Verification Code',
                        style: textTheme.titleMedium,
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'Sent to ${_emailCtrl.text.trim()} (${_phoneCtrl.text.isNotEmpty ? "+91 ${_phoneCtrl.text.trim()}" : "registered device"})',
                        style: textTheme.bodyMedium,
                      ),
                      const SizedBox(height: 12),
                      TextField(
                        controller: _otpCtrl,
                        keyboardType: TextInputType.number,
                        maxLength: 6,
                        decoration: const InputDecoration(
                          labelText: '6-Digit Code',
                          hintText: '123456',
                        ),
                      ),
                      const SizedBox(height: 12),
                      OlmeraButton(
                        label: _submitting ? 'Signing in...' : 'Verify & Sign In',
                        variant: OlmeraButtonVariant.accent,
                        loading: _submitting,
                        onPressed: _completeAuth,
                      ),
                      const SizedBox(height: 8),
                      OlmeraButton(
                        label: 'Back',
                        variant: OlmeraButtonVariant.outline,
                        onPressed: () => setState(() => _otpStep = false),
                      ),
                    ],
                    if (_error != null) ...[
                      const SizedBox(height: 12),
                      Text(
                        _error!,
                        style: const TextStyle(
                          color: OlmeraColors.terracotta,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              if (_selectedRole == UserRole.patient && !_otpStep) ...[
                const SizedBox(height: 12),
                Center(
                  child: TextButton(
                    onPressed: () => setState(() => _isRegister = !_isRegister),
                    child: Text(
                      _isRegister
                          ? 'Already registered? Sign in'
                          : 'New patient? Register with Olmera',
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
