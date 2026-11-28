CREATE TABLE users (
    user_id varchar(64) PRIMARY KEY,
    username varchar(80) NOT NULL UNIQUE,
    name varchar(120) NOT NULL,
    role varchar(20) NOT NULL CHECK (role IN ('shipper', 'transporter', 'admin')),
    company varchar(160) NOT NULL DEFAULT '',
    city varchar(100) NOT NULL DEFAULT '',
    location varchar(200) NOT NULL DEFAULT '',
    phone varchar(20) NOT NULL DEFAULT '',
    email varchar(120) NOT NULL DEFAULT '',
    password_hash text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_unique ON users (lower(email)) WHERE email <> '';
CREATE TABLE app_state (
    key text PRIMARY KEY,
    version integer NOT NULL DEFAULT 1,
    revision bigint NOT NULL DEFAULT 0,
    data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    updated_by varchar(64) NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
