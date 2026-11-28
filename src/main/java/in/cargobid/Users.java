package in.cargobid;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import java.util.List;

@Repository
class Users {
    private final JdbcTemplate jdbc;
    record Account(ObjectNode profile, String username, String hash, boolean active) { }
    Users(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    Account find(String login) {
        List<Account> users = jdbc.query("SELECT * FROM users WHERE username = ? OR lower(user_id) = lower(?)", (rs, row) -> {
            var p = Json.object();
            p.put("id",rs.getString("user_id"));
            for (String field : List.of("name","role","company","city","location","phone","email")) p.put(field,rs.getString(field));
            return new Account(p,rs.getString("username"),rs.getString("password_hash"),rs.getBoolean("active"));
        },login,login.toUpperCase());
        return users.isEmpty() ? null : users.getFirst();
    }

    void create(String username, ObjectNode profile, String hash, boolean active) {
        jdbc.update("INSERT INTO users (user_id,username,name,role,company,city,location,phone,email,password_hash,active) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            Json.text(profile,"id"),username,Json.text(profile,"name"),Json.text(profile,"role"),Json.text(profile,"company"),Json.text(profile,"city"),Json.text(profile,"location"),Json.text(profile,"phone"),Json.text(profile,"email"),hash,active);
    }

    ObjectNode update(String id, JsonNode body) {
        Account account = find(id);
        if (account == null || !account.active()) throw new ApiException(404,"User not found.");
        var profile = account.profile();
        boolean changed = false;
        for (String field : List.of("name","company","city","location","phone","email")) {
            if (!body.path(field).isTextual()) continue;
            String value = Json.text(body,field);
            if (field.equals("name") && value.length()<2) continue;
            int limit = switch (field) { case "company" -> 160; case "city" -> 100; case "location" -> 200; case "phone" -> 20; default -> 120; };
            if (field.equals("email")) value = value.toLowerCase();
            profile.put(field,value.substring(0,Math.min(limit,value.length())));
            changed = true;
        }
        if (!changed) throw new ApiException(400,"No valid fields to update.");
        jdbc.update("UPDATE users SET name=?,company=?,city=?,location=?,phone=?,email=?,updated_at=now() WHERE user_id=?",
            Json.text(profile,"name"),Json.text(profile,"company"),Json.text(profile,"city"),Json.text(profile,"location"),Json.text(profile,"phone"),Json.text(profile,"email"),id);
        return profile;
    }
}
