package in.cargobid;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT, properties={
    "spring.datasource.url=${TEST_DATABASE_URL:jdbc:postgresql://localhost:5432/cargobid_test}",
    "cargobid.jwt-secret=cargobid-integration-test-secret-1234567890", "cargobid.production=false"
})
class MigrationIntegrationTest {
    @Autowired TestRestTemplate http;
    @Autowired JdbcTemplate jdbc;
    @Autowired StateNormalizer normalizer;
    @Autowired Users users;
    @Autowired PasswordEncoder passwords;

    @BeforeEach void clear() {
        String database=jdbc.queryForObject("SELECT current_database()",String.class);
        if (database==null || !database.endsWith("_test")) throw new IllegalStateException("Tests require a dedicated database ending in _test.");
        jdbc.update("DELETE FROM app_state"); jdbc.update("DELETE FROM users");
    }

    private ResponseEntity<JsonNode> request(HttpMethod method, String path, Object body, String cookie) {
        var headers=new HttpHeaders(); headers.setContentType(MediaType.APPLICATION_JSON);
        if (cookie!=null) headers.add(HttpHeaders.COOKIE,cookie);
        return http.exchange(path,method,new HttpEntity<>(body,headers),JsonNode.class);
    }
    private String login(String username) {
        var result=request(HttpMethod.POST,"/api/auth/login",Map.of("username",username,"password","cargobid"),null);
        assertThat(result.getStatusCode()).isEqualTo(HttpStatus.OK);
        return result.getHeaders().getFirst(HttpHeaders.SET_COOKIE).split(";")[0];
    }

    @Test void authenticationProfilesAndStaticResources() {
        assertThat(request(HttpMethod.GET,"/api/state",null,null).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        var registered=request(HttpMethod.POST,"/api/auth/register",Map.of("username","testshipper","name","Test Shipper","role","shipper","password","long-password-123"),null);
        assertThat(registered.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        String cookie=registered.getHeaders().getFirst(HttpHeaders.SET_COOKIE).split(";")[0];
        assertThat(registered.getHeaders().getFirst(HttpHeaders.SET_COOKIE)).contains("HttpOnly","SameSite=Strict");
        assertThat(users.find("testshipper").hash()).startsWith("$2");
        assertThat(request(HttpMethod.PUT,"/api/auth/profile",Map.of("city","Delhi","phone","9999999999"),cookie).getBody().path("user").path("city").asText()).isEqualTo("Delhi");
        assertThat(request(HttpMethod.GET,"/api/auth/me",null,cookie).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(request(HttpMethod.POST,"/api/auth/login",Map.of("username","testshipper","password","incorrect"),null).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(http.getForEntity("/",String.class).getBody()).contains("CargoBid");
        for (String path : new String[]{"/.env","/pom.xml","/src/main/resources/application.properties","/server.js","/package.json"}) assertThat(http.getForEntity(path,String.class).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        var headers=new HttpHeaders(); headers.setOrigin("https://evil.example");
        assertThat(http.exchange("/api/auth/logout",HttpMethod.POST,new HttpEntity<>(null,headers),String.class).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(request(HttpMethod.POST,"/api/auth/logout",null,cookie).getHeaders().getFirst(HttpHeaders.SET_COOKIE)).contains("Max-Age=0");
    }

    @Test void statePersistenceLegacyRepairConflictsAndResetBackup() {
        String cookie=login("rakesh");
        var state=normalizer.empty(); state.put("clock",1700000000000L); state.put("seq","corrupt");
        ((com.fasterxml.jackson.databind.node.ArrayNode)state.path("users")).add(Json.object().put("id","U-S01").put("role","shipper"));
        var saved=request(HttpMethod.PUT,"/api/state",Map.of("data",state,"revision",0),cookie);
        assertThat(saved.getStatusCode()).isEqualTo(HttpStatus.OK);
        var loaded=request(HttpMethod.GET,"/api/state",null,cookie).getBody();
        assertThat(loaded.path("data").path("clock").isObject()).isTrue();
        assertThat(loaded.path("data").path("users").get(0).path("name").asText()).isEqualTo("Rakesh Sharma");
        assertThat(jdbc.queryForObject("SELECT data->>'v' FROM app_state WHERE key='main'",String.class)).isEqualTo("1");
        var first=CompletableFuture.supplyAsync(() -> request(HttpMethod.PUT,"/api/state",Map.of("data",state,"revision",1),cookie));
        var second=CompletableFuture.supplyAsync(() -> request(HttpMethod.PUT,"/api/state",Map.of("data",state,"revision",1),cookie));
        assertThat(java.util.List.of(first.join().getStatusCode().value(),second.join().getStatusCode().value())).containsExactlyInAnyOrder(200,409);
        assertThat(request(HttpMethod.POST,"/api/state/reset",null,cookie).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM app_state WHERE key LIKE 'backup-%'",Integer.class)).isEqualTo(1);
    }

    @Test void postLoadPersistsMatchesAndRejectsOtherRoles() {
        String cookie=login("rakesh");
        var state=normalizer.empty();
        ((com.fasterxml.jackson.databind.node.ArrayNode)state.path("transporters")).add(Json.object().put("userId","U-T01").put("homeBase","Jaipur"));
        request(HttpMethod.PUT,"/api/state",Map.of("data",state,"revision",0),cookie);
        var payload=Json.object().put("originCity","Jaipur").put("destinationCity","Delhi").put("materialName","Steel").put("tons",18).put("truckType","open").put("pickFrom",System.currentTimeMillis()+7200000);
        var posted=request(HttpMethod.POST,"/api/loads",payload,cookie);
        assertThat(posted.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        var load=posted.getBody().path("load");
        assertThat(load.path("notified").get(0).asText()).isEqualTo("U-T01");
        assertThat(load.path("distanceKm").asDouble()).isGreaterThan(200);
        assertThat(request(HttpMethod.POST,"/api/loads",payload,cookie).getBody().path("duplicate").asBoolean()).isTrue();
        assertThat(request(HttpMethod.GET,"/api/loads/"+load.path("id").asText(),null,cookie).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(request(HttpMethod.GET,"/api/loads?shipperId=U-S01&status=open",null,cookie).getBody().path("loads").size()).isEqualTo(1);
        assertThat(request(HttpMethod.POST,"/api/loads",payload,login("vikram")).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        payload.put("shipperId","other");
        assertThat(request(HttpMethod.POST,"/api/loads",payload,cookie).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }
}
