import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/image/company_logo_url.dart';
import '../../features/auth/presentation/providers/auth_providers.dart';
import 'authorized_company_logo.dart';

/// The company's own mark when one is saved, and [fallback] when there is none.
///
/// The company chose a logo, so every place that draws the company's identity
/// asks here first instead of drawing the built-in Al-Marwa emblem: the side
/// bar, the sign-in screen, and anything else that shows who this program
/// belongs to. The fallback is the emblem, so an installation that never
/// uploaded a logo looks exactly as it did before.
///
/// The bytes come through the API client (see [AuthorizedCompanyLogo]) rather
/// than an image URL, because the signed-in route refuses a request that does
/// not carry the session.
class CompanyBrandMark extends ConsumerWidget {
  const CompanyBrandMark({
    super.key,
    this.width,
    this.height,
    this.fit = BoxFit.contain,
    required this.fallback,
  });

  final double? width;
  final double? height;
  final BoxFit fit;
  final Widget fallback;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final branding = ref.watch(companyBrandingProvider).asData?.value;
    final base = ref.watch(appConfigProvider).apiBaseUrl;
    final url = branding == null ? null : companyLogoUrl(base, branding);
    if (url == null || url.isEmpty) return fallback;
    return AuthorizedCompanyLogo(
      url: url,
      width: width,
      height: height,
      fit: fit,
      fallback: fallback,
    );
  }
}

/// The company's name as the server reports it, falling back to the name the
/// program shipped with while the branding is still loading.
String companyBrandName(
  WidgetRef ref, {
  required String fallback,
  required bool arabic,
}) {
  final branding = ref.watch(companyBrandingProvider).asData?.value;
  final name = (branding?[arabic ? 'nameAr' : 'nameEn'] ?? '').toString().trim();
  return name.isEmpty ? fallback : name;
}
