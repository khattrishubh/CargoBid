package in.cargobid;

import com.nimbusds.jose.jwk.source.ImmutableSecret;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.filter.OncePerRequestFilter;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;

@Configuration
class SecurityConfig {
    static final String COOKIE = "cargobid_session";
    final boolean production;
    private final JwtEncoder encoder;
    private final JwtDecoder decoder;

    SecurityConfig(@Value("${cargobid.production}") boolean production, @Value("${cargobid.jwt-secret}") String secret) {
        this.production = production;
        if (secret.length()<32 || secret.startsWith("replace-with") || (production && secret.equals("cargobid-development-secret-key-1234567890"))) {
            throw new IllegalStateException("Set JWT_SECRET to a random secret of at least 32 characters.");
        }
        var key = new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8),"HmacSHA256");
        encoder = new NimbusJwtEncoder(new ImmutableSecret<>(key));
        var nimbus = NimbusJwtDecoder.withSecretKey(key).macAlgorithm(MacAlgorithm.HS256).build();
        nimbus.setJwtValidator(JwtValidators.createDefaultWithIssuer("cargobid"));
        decoder = nimbus;
    }

    String token(Users.Account user) {
        Instant now = Instant.now();
        var claims = JwtClaimsSet.builder().issuer("cargobid").subject(Json.text(user.profile(),"id"))
            .issuedAt(now).expiresAt(now.plusSeconds(28800)).claim("role",Json.text(user.profile(),"role")).build();
        return encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(),claims)).getTokenValue();
    }

    @Bean PasswordEncoder passwordEncoder() { return new BcryptPasswords(); }

    @Bean
    @org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication
    SecurityFilterChain security(HttpSecurity http, Users users) throws Exception {
        http.csrf(csrf -> csrf.disable()).sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS));
        http.authorizeHttpRequests(auth -> auth
            .requestMatchers("/api/health","/api/auth/login","/api/auth/register","/api/auth/logout","/api/auth/me").permitAll()
            .requestMatchers("/api/state/**","/api/state","/api/loads/**","/api/loads","/api/auth/profile","/api/auth/geocode").authenticated()
            .anyRequest().permitAll());
        http.exceptionHandling(e -> e.authenticationEntryPoint((req,res,ex) -> error(res,401,"Sign in required.")));
        http.addFilterBefore(new OncePerRequestFilter() {
            @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
                if (req.getRequestURI().startsWith("/api/")) {
                    res.setHeader("Cache-Control","no-store");
                    String origin = req.getHeader("Origin");
                    String expected = req.getScheme()+"://"+req.getHeader("Host");
                    if (!List.of("GET","HEAD","OPTIONS").contains(req.getMethod()) && origin != null && !origin.equals(expected)) {
                        error(res,403,"Cross-origin request denied."); return;
                    }
                    if (req.getContentLengthLong()>8*1024*1024) { error(res,413,"Request exceeds the 8 MB limit."); return; }
                }
                if (req.getCookies()!=null) for (var cookie : req.getCookies()) {
                    if (!COOKIE.equals(cookie.getName())) continue;
                    try {
                        var claims = decoder.decode(cookie.getValue());
                        var account = users.find(claims.getSubject());
                        if (account != null && account.active()) {
                            var authentication = new UsernamePasswordAuthenticationToken(Json.text(account.profile(),"id"),null,
                                List.of(new SimpleGrantedAuthority("ROLE_"+Json.text(account.profile(),"role"))));
                            SecurityContextHolder.getContext().setAuthentication(authentication);
                        }
                    } catch (JwtException ignored) { }
                }
                chain.doFilter(req,res);
            }
        },UsernamePasswordAuthenticationFilter.class);
        return http.build();
    }

    static void error(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status); response.setContentType("application/json");
        response.getWriter().write(Json.object().put("error",message).toString());
    }
}
