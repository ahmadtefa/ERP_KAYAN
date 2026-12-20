import '../../../../core/error/failure.dart';
import '../../../../core/logging/app_logger.dart';
import '../../../../core/result/result.dart';
import '../../../../core/storage/token_store.dart';
import '../../domain/entities/app_user.dart';
import '../../domain/repositories/auth_repository.dart';
import '../datasources/auth_remote_data_source.dart';
import '../models/auth_dtos.dart';

class AuthRepositoryImpl implements AuthRepository {
  AuthRepositoryImpl(this._remote, this._tokenStore);

  final AuthRemoteDataSource _remote;
  final TokenStore _tokenStore;
  static final _log = AppLogger.of('AuthRepository');

  @override
  Future<Result<AppUser>> signIn({
    required String username,
    required String password,
  }) async {
    try {
      final json = await _remote.login(username: username, password: password);

      final tokens = TokenPairDto.fromJson(json);
      await _tokenStore.saveTokens(
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      );

      // The user object may be nested under `user` or returned flat.
      final userJson = json['user'] is Map<String, dynamic>
          ? json['user'] as Map<String, dynamic>
          : json;

      final user = UserDto(userJson).toDomain();
      _log.info('Sign-in succeeded for user ${user.id}');
      return Success(user);
    } on Failure catch (failure) {
      _log.warning('تعذّر تسجيل الدخول: ${failure.runtimeType}');
      return ResultFailure(failure);
    } on FormatException catch (e) {
      // The password was accepted and a session was issued, but the answer
      // lacks the account the interface needs. Say so plainly: the usual
      // causes are an API and a program from different versions, or a company
      // whose setup was never completed. The technical detail goes to the log,
      // never to the screen.
      _log.severe('Sign-in answer could not be read: ${e.message}');
      await _tokenStore.clear();
      return const ResultFailure(IncompleteSignInFailure());
    } catch (e) {
      _log.severe('Sign-in error', e);
      return ResultFailure(ServerFailure('تعذّر تسجيل الدخول. تأكد من اسم المستخدم وكلمة المرور وأعد المحاولة.', e));
    }
  }

  @override
  Future<Result<AppUser?>> restoreSession() async {
    try {
      final token = await _tokenStore.readAccessToken();
      if (token == null || token.isEmpty) return const Success(null);

      final json = await _remote.currentUser();
      final userJson = json['user'] is Map<String, dynamic>
          ? json['user'] as Map<String, dynamic>
          : json;
      return Success(UserDto(userJson).toDomain());
    } on Failure catch (failure) {
      // A refused token is dead and must not be replayed. A network failure
      // is not a verdict on the token: clearing it would sign the person out
      // for a dropped connection, so those credentials are kept for the next
      // attempt.
      if (failure is AuthFailure || failure is SessionExpiredFailure) {
        await _tokenStore.clear();
      }
      return ResultFailure(failure);
    } catch (e) {
      await _tokenStore.clear();
      return ResultFailure(ServerFailure('تعذّر استرجاع الجلسة', e));
    }
  }

  @override
  Future<Result<void>> signOut() async {
    // Read the refresh token before clearing: it names the session to end on
    // the server. Without it the server ends every session of the account,
    // which would sign this person out of their other machines too.
    final refreshToken = await _tokenStore.readRefreshToken();
    try {
      await _remote.logout(refreshToken: refreshToken);
    } catch (_) {
      // Network failure during logout must not prevent local sign-out.
    } finally {
      await _tokenStore.clear();
    }
    return const Success(null);
  }
}
