package in.cargobid;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

@Component
@Profile("mongo-import")
class MongoImport implements ApplicationRunner {
    private final JdbcTemplate jdbc;
    private final Users users;
    private final StateNormalizer normalizer;
    MongoImport(JdbcTemplate jdbc, Users users, StateNormalizer normalizer) { this.jdbc=jdbc; this.users=users; this.normalizer=normalizer; }

    @Override @Transactional public void run(ApplicationArguments args) throws Exception {
        // Refuse to merge accounts or overwrite a running application's state.
        Long count=jdbc.queryForObject("SELECT (SELECT count(*) FROM users)+(SELECT count(*) FROM app_state)",Long.class);
        if (count!=null && count>0) throw new IllegalStateException("Import requires an empty target database.");
        var userRows=read(args,"users-file");
        var states=read(args,"state-file");
        for (var raw : userRows) {
            var profile=Json.object();
            profile.put("id",Json.text(raw,"userId"));
            for (String field : List.of("name","role","company","city","location","phone","email")) profile.put(field,Json.text(raw,field));
            String hash=Json.text(raw,"passwordHash");
            if (Json.text(profile,"id").isEmpty() || !hash.matches("\\$2[aby]\\$.*")) throw new IllegalArgumentException("Invalid imported user or bcrypt password hash.");
            users.create(Json.text(raw,"username").toLowerCase(),profile,hash,raw.path("active").asBoolean(true));
        }
        for (var raw : states) {
            var data=normalizer.normalize(raw.path("data"));
            String key=Json.text(raw,"key");
            if (key.isEmpty()) throw new IllegalArgumentException("Imported state has no key.");
            jdbc.update("INSERT INTO app_state (key,version,revision,data,updated_by) VALUES (?,1,?,?::jsonb,?)",
                key,raw.path("revision").asLong(),data.toString(),Json.text(raw,"updatedBy").isEmpty()?"mongo-import":Json.text(raw,"updatedBy"));
        }
        System.out.println("Imported "+userRows.size()+" accounts and "+states.size()+" application snapshots.");
    }
    private JsonNode read(ApplicationArguments args, String key) throws Exception {
        var values=args.getOptionValues(key);
        if (values==null || values.size()!=1) throw new IllegalArgumentException("Specify --"+key+"=/absolute/path/export.json");
        var data=Json.read(Files.readString(Path.of(values.getFirst())));
        if (!data.isArray()) throw new IllegalArgumentException("Import files must contain JSON arrays (mongoexport --jsonArray).");
        return data;
    }
}
