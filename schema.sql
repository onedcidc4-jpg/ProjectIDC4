-- IDC4 Fackrack Database Schema & Seed (544 Racks)

CREATE TABLE IF NOT EXISTS racks (
    id VARCHAR(40) PRIMARY KEY,
    rack_code VARCHAR(40) UNIQUE NOT NULL,
    area_key VARCHAR(20) NOT NULL,
    area_label VARCHAR(50) NOT NULL,
    zone_name VARCHAR(20) NOT NULL,
    row_key VARCHAR(20) NOT NULL,
    row_label VARCHAR(50) NOT NULL,
    total_u SMALLINT NOT NULL DEFAULT 42 CHECK (total_u > 0),
    rack_weight_kg NUMERIC(6,2) NOT NULL DEFAULT 110.00 CHECK (rack_weight_kg >= 0),
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS devices (
    id BIGSERIAL PRIMARY KEY,
    rack_id VARCHAR(40) NOT NULL REFERENCES racks(id) ON DELETE RESTRICT,
    device_type VARCHAR(30) NOT NULL,
    vendor_model VARCHAR(120) NOT NULL,
    serial_number VARCHAR(80),
    pdu_input VARCHAR(60),
    power_input VARCHAR(10) NOT NULL DEFAULT 'Dual' CHECK (power_input IN ('Dual', 'Single')),
    server_weight_kg NUMERIC(6,2) NOT NULL DEFAULT 1.00 CHECK (server_weight_kg >= 0),
    u_start SMALLINT NOT NULL CHECK (u_start >= 1),
    u_height SMALLINT NOT NULL DEFAULT 1 CHECK (u_height >= 1),
    face VARCHAR(10) NOT NULL DEFAULT 'front' CHECK (face IN ('front', 'rear', 'both')),
    owner_team VARCHAR(80),
    status VARCHAR(20) NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'offline')),
    notes TEXT,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_devices_rack_u ON devices(rack_id, u_start);

-- Seed Network 1 & 2 (10 Racks each)
INSERT INTO racks (id, rack_code, area_key, area_label, zone_name, row_key, row_label, total_u, rack_weight_kg)
SELECT
    'IDC4-NET' || n || '-R' || LPAD(r::text, 2, '0'),
    'IDC4-NET' || n || '-R' || LPAD(r::text, 2, '0'),
    'net' || n,
    'Network ' || n,
    'Zone ' || n,
    'NET' || n,
    'Network ' || n || ' (10 Racks)',
    42,
    110.00
FROM generate_series(1, 2) AS n, generate_series(1, 10) AS r
ON CONFLICT (id) DO NOTHING;

-- Seed Telecom 1 & 2 (10 Racks each)
INSERT INTO racks (id, rack_code, area_key, area_label, zone_name, row_key, row_label, total_u, rack_weight_kg)
SELECT
    'IDC4-TEL' || t || '-R' || LPAD(r::text, 2, '0'),
    'IDC4-TEL' || t || '-R' || LPAD(r::text, 2, '0'),
    'tel' || t,
    'Telecom ' || t,
    'Zone ' || t,
    'TEL' || t,
    'Telecom ' || t || ' (10 Racks)',
    42,
    110.00
FROM generate_series(1, 2) AS t, generate_series(1, 10) AS r
ON CONFLICT (id) DO NOTHING;

-- Seed DC Hall Zone 1 & 2 (12 Rows x 21 Racks = 252 Racks each)
INSERT INTO racks (id, rack_code, area_key, area_label, zone_name, row_key, row_label, total_u, rack_weight_kg)
SELECT
    'IDC4-Z' || z || '-R' || LPAD(rw::text, 2, '0') || '-' || LPAD(r::text, 2, '0'),
    'IDC4-Z' || z || '-R' || LPAD(rw::text, 2, '0') || '-' || LPAD(r::text, 2, '0'),
    'dc_z' || z,
    'DC Hall Zone ' || z,
    'Zone ' || z,
    'ROW' || LPAD(rw::text, 2, '0'),
    'Row ' || LPAD(rw::text, 2, '0'),
    42,
    110.00
FROM generate_series(1, 2) AS z, generate_series(1, 12) AS rw, generate_series(1, 21) AS r
ON CONFLICT (id) DO NOTHING;

-- Device In/Out Movement Logs
CREATE TABLE IF NOT EXISTS device_logs (
    id BIGSERIAL PRIMARY KEY,
    action VARCHAR(30) NOT NULL,
    rack_id VARCHAR(40) NOT NULL,
    u_position VARCHAR(30) NOT NULL,
    device_detail VARCHAR(180) NOT NULL,
    serial_number VARCHAR(80),
    pdu_input VARCHAR(60),
    power_input VARCHAR(10),
    server_weight_kg NUMERIC(6,2),
    staff_name VARCHAR(100) NOT NULL,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_device_logs_created_at ON device_logs(created_at DESC);

ALTER TABLE devices ADD COLUMN IF NOT EXISTS storage_slots JSONB DEFAULT '[]'::jsonb;

ALTER TABLE racks ADD COLUMN IF NOT EXISTS phase INTEGER NOT NULL DEFAULT 1;
ALTER TABLE racks ADD COLUMN IF NOT EXISTS rack_name VARCHAR(120) DEFAULT '';
ALTER TABLE racks ADD COLUMN IF NOT EXISTS power_source_a VARCHAR(80) DEFAULT '';
ALTER TABLE racks ADD COLUMN IF NOT EXISTS power_source_b VARCHAR(80) DEFAULT '';
ALTER TABLE devices ADD COLUMN IF NOT EXISTS pdu_a VARCHAR(60);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS pdu_b VARCHAR(60);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS inspector_name VARCHAR(100);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS customer_no VARCHAR(60);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS ticket_no VARCHAR(60);
ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS owner_team VARCHAR(80);
ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS inspector_name VARCHAR(100);
ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120);
ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS customer_no VARCHAR(60);
ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS ticket_no VARCHAR(60);
ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS pdu_a VARCHAR(60);
ALTER TABLE device_logs ADD COLUMN IF NOT EXISTS pdu_b VARCHAR(60);
