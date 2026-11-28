package in.cargobid;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.*;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

@RestController
@RequestMapping("/api/auth")
class AuthController {
    private final Users users;
    private final SecurityConfig security;
    private final PasswordEncoder passwords;
    private final String demoPassword;
    static final JsonNode DEMOS = Json.resource("demo-accounts.json");
    private final Map<String, Attempt> attempts = new ConcurrentHashMap<>();
    private record Attempt(long start, int count) { }

    AuthController(Users users, SecurityConfig security, PasswordEncoder passwords, @Value("${cargobid.demo-password}") String demoPassword) {
        this.users=users; this.security=security; this.passwords=passwords; this.demoPassword=demoPassword;
    }

    private ResponseEntity<?> issue(Users.Account account, int status) {
        var cookie = ResponseCookie.from(SecurityConfig.COOKIE,security.token(account)).httpOnly(true).secure(security.production)
            .sameSite("Strict").path("/").maxAge(Duration.ofHours(8)).build();
        return ResponseEntity.status(status).header(HttpHeaders.SET_COOKIE,cookie.toString()).body(Map.of("user",account.profile()));
    }

    private String demoName(String login) {
        var names = DEMOS.fieldNames();
        while (names.hasNext()) {
            String name=names.next();
            if (name.equals(login) || Json.text(DEMOS.path(name),"id").equalsIgnoreCase(login) || (login.contains("@") && name.equals(login.split("@")[0]))) return name;
        }
        return null;
    }

    private synchronized Users.Account demo(String name) {
        var profile=(ObjectNode)DEMOS.path(name);
        var existing=users.find(Json.text(profile,"id"));
        if (existing==null) users.create(name,profile,passwords.encode(demoPassword),true);
        return users.find(Json.text(profile,"id"));
    }

    @PostMapping("/login") ResponseEntity<?> login(@RequestBody JsonNode body, HttpServletRequest request) {
        long now=System.currentTimeMillis();
        attempts.entrySet().removeIf(entry -> now-entry.getValue().start()>900000);
        var attempt=attempts.compute(request.getRemoteAddr(),(ip,old) -> old==null ? new Attempt(now,1) : new Attempt(old.start(),old.count()+1));
        if (attempt.count()>20) throw new ApiException(429,"Too many sign-in attempts. Try again in 15 minutes.");
        String login=Json.text(body,"username").toLowerCase();
        String password=body.path("password").asText("");
        if (login.isEmpty() || !body.path("password").isTextual() || password.length()>128) throw new ApiException(400,"Username and password are required.");
        var account=users.find(login);
        String demoName=demoName(login);
        if (account==null && !security.production && password.equals(demoPassword) && demoName!=null) account=demo(demoName);
        if (account==null || !account.active() || !passwords.matches(password,account.hash())) throw new ApiException(401,"Invalid username or password.");
        return issue(account,200);
    }

    @PostMapping("/register") ResponseEntity<?> register(@RequestBody JsonNode body) {
        String username=Json.text(body,"username").toLowerCase();
        String name=Json.text(body,"name"), role=Json.text(body,"role"), password=body.path("password").asText("");
        if (!username.matches("[a-z0-9][a-z0-9._-]{2,39}") || name.length()<2 || name.length()>120 || !java.util.List.of("shipper","transporter").contains(role) || !body.path("password").isTextual() || password.length()<10 || password.length()>128) throw new ApiException(400,"Provide a valid username, name, role and password (10–128 characters).");
        if (users.find(username)!=null) throw new ApiException(409,"That username is already registered.");
        var profile=Json.object().put("id","U-"+(role.equals("shipper")?"S":"T")+"-"+UUID.randomUUID().toString().replace("-","").substring(0,16)).put("name",name).put("role",role);
        String company=Json.text(body,"company"); profile.put("company",company.isEmpty()?name:company.substring(0,Math.min(160,company.length())));
        for (String field : java.util.List.of("city","location","phone","email")) {
            String value=Json.text(body,field); int max=switch(field) { case "city" -> 100; case "location" -> 200; case "phone" -> 20; default -> 120; };
            profile.put(field,(field.equals("email")?value.toLowerCase():value).substring(0,Math.min(max,value.length())));
        }
        users.create(username,profile,passwords.encode(password),true);
        return issue(users.find(username),201);
    }

    @GetMapping("/me") ResponseEntity<?> me(@RequestParam(required=false) String as, Authentication authentication) {
        if (!security.production && as!=null) {
            String name=demoName(as.toLowerCase());
            if (name!=null) return issue(demo(name),200);
        }
        if (authentication==null) throw new ApiException(401,"Sign in required.");
        var account=users.find(authentication.getName());
        if (account==null || !account.active()) throw new ApiException(401,"Session is no longer valid.");
        return ResponseEntity.ok(Map.of("user",account.profile()));
    }

    @PutMapping("/profile") Map<String,ObjectNode> profile(@RequestBody JsonNode body, Authentication authentication) {
        return Map.of("user",users.update(authentication.getName(),body));
    }

    @PostMapping("/logout") ResponseEntity<Void> logout() {
        return ResponseEntity.noContent().header(HttpHeaders.SET_COOKIE,ResponseCookie.from(SecurityConfig.COOKIE,"").httpOnly(true).secure(security.production).sameSite("Strict").path("/").maxAge(0).build().toString()).build();
    }
}
