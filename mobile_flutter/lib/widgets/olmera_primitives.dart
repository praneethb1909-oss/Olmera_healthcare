import 'package:material_ui/material_ui.dart';
import 'package:flutter_svg/flutter_svg.dart';
import '../app/theme.dart';
import '../core/constants/app_config.dart';

/// Renders the official Olmera SVG logo mark without redrawing or recolouring.
class OlmeraLogoMark extends StatelessWidget {
  final double size;
  final bool onDark;

  const OlmeraLogoMark({
    super.key,
    this.size = 28,
    this.onDark = false,
  });

  @override
  Widget build(BuildContext context) {
    final asset = onDark
        ? 'assets/brand/logo-mark-light-on-dark.svg'
        : 'assets/brand/logo-mark-dark-on-light.svg';
    return SvgPicture.asset(
      asset,
      width: size,
      height: size,
      semanticsLabel: 'Olmera Healthcare logo',
    );
  }
}

class OlmeraEmergencyBanner extends StatelessWidget {
  const OlmeraEmergencyBanner({super.key});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: OlmeraColors.terracotta.withValues(alpha: 0.12),
        border: Border.all(color: OlmeraColors.terracotta.withValues(alpha: 0.4)),
        borderRadius: BorderRadius.circular(OlmeraRadii.button),
      ),
      child: Row(
        children: [
          const Icon(Icons.emergency_outlined,
              color: OlmeraColors.terracotta, size: 20),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              'Medical emergency? Call 108 / 112 immediately.',
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                    color: Theme.of(context).colorScheme.onSurface,
                    fontWeight: FontWeight.w600,
                  ),
            ),
          ),
        ],
      ),
    );
  }
}

class OlmeraCard extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  final Color? borderColor;

  const OlmeraCard({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
    this.borderColor,
  });

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Container(
      width: double.infinity,
      padding: padding,
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: BorderRadius.circular(OlmeraRadii.card),
        border: Border.all(
          color: borderColor ??
              (isDark ? OlmeraColors.darkLine : OlmeraColors.line),
        ),
      ),
      child: child,
    );
  }
}

enum OlmeraButtonVariant { primary, accent, outline, danger }

class OlmeraButton extends StatelessWidget {
  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;
  final OlmeraButtonVariant variant;
  final bool loading;

  const OlmeraButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.icon,
    this.variant = OlmeraButtonVariant.primary,
    this.loading = false,
  });

  @override
  Widget build(BuildContext context) {
    final child = loading
        ? const SizedBox(
            width: 20,
            height: 20,
            child: CircularProgressIndicator(strokeWidth: 2),
          )
        : Row(
            mainAxisSize: MainAxisSize.min,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              if (icon != null) ...[
                Icon(icon, size: 20),
                const SizedBox(width: 8),
              ],
              Flexible(
                child: Text(
                  label,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          );

    if (variant == OlmeraButtonVariant.outline) {
      return OutlinedButton(
        onPressed: loading ? null : onPressed,
        child: child,
      );
    }

    Color bg;
    Color fg;
    switch (variant) {
      case OlmeraButtonVariant.accent:
        bg = OlmeraColors.signalCoral;
        fg = OlmeraColors.ink;
        break;
      case OlmeraButtonVariant.danger:
        bg = OlmeraColors.terracotta;
        fg = Colors.white;
        break;
      case OlmeraButtonVariant.primary:
      case OlmeraButtonVariant.outline:
        bg = Theme.of(context).colorScheme.primary;
        fg = Colors.white;
        break;
    }

    return ElevatedButton(
      onPressed: loading ? null : onPressed,
      style: ElevatedButton.styleFrom(
        backgroundColor: bg,
        foregroundColor: fg,
      ),
      child: child,
    );
  }
}

/// India (+91) pre-filled phone input field.
class IndianPhoneField extends StatelessWidget {
  final TextEditingController controller;
  final String label;

  const IndianPhoneField({
    super.key,
    required this.controller,
    this.label = 'Mobile Number',
  });

  @override
  Widget build(BuildContext context) {
    return TextFormField(
      controller: controller,
      keyboardType: TextInputType.phone,
      decoration: InputDecoration(
        labelText: label,
        prefixText: '${AppConfig.defaultCountryCode} ',
        prefixStyle: const TextStyle(fontWeight: FontWeight.w600),
        hintText: '9876543210',
      ),
    );
  }
}

class StatusStateView extends StatelessWidget {
  final IconData icon;
  final String title;
  final String message;

  const StatusStateView({
    super.key,
    required this.icon,
    required this.title,
    required this.message,
  });

  @override
  Widget build(BuildContext context) {
    return OlmeraCard(
      child: Row(
        children: [
          Icon(icon, color: Theme.of(context).colorScheme.primary, size: 28),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 2),
                Text(message, style: Theme.of(context).textTheme.bodyMedium),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
