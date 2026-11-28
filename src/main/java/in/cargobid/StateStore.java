package in.cargobid;

import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
class StateStore {
    private final JdbcTemplate jdbc;
    record Snapshot(long revision, ObjectNode data) { }
    StateStore(JdbcTemplate jdbc) { this.jdbc=jdbc; }

    // A transaction advisory lock also covers the first write, before a row exists.
    void lock() { jdbc.queryForObject("SELECT pg_advisory_xact_lock(732648112)",Object.class); }

    Snapshot read() {
        var rows=jdbc.query("SELECT revision,data::text FROM app_state WHERE key='main'",(rs,row) -> new Snapshot(rs.getLong(1),(ObjectNode)Json.read(rs.getString(2))));
        return rows.isEmpty()?null:rows.getFirst();
    }

    long save(ObjectNode data, String user) {
        return jdbc.queryForObject("""
            INSERT INTO app_state (key,version,revision,data,updated_by) VALUES ('main',1,1,?::jsonb,?)
            ON CONFLICT (key) DO UPDATE SET data=EXCLUDED.data,revision=app_state.revision+1,
                updated_by=EXCLUDED.updated_by,updated_at=now(),version=1 RETURNING revision
            """,Long.class,data.toString(),user);
    }

    void backup(Snapshot state, String user) {
        jdbc.update("INSERT INTO app_state (key,revision,data,updated_by) VALUES (?, ?, ?::jsonb, ?)","backup-"+java.util.UUID.randomUUID(),state.revision(),state.data().toString(),user);
    }
}
