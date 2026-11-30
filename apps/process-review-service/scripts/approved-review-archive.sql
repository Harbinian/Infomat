CREATE TABLE approved_batches (
    batch_id VARCHAR(190) PRIMARY KEY,
    source_root TEXT NOT NULL,
    outcome ENUM('unanimous') NOT NULL,
    confirmation TEXT NOT NULL,
    batch_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    material_count INT UNSIGNED NOT NULL CHECK (material_count > 0),
    recorded_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE approved_materials (
    batch_id VARCHAR(190) NOT NULL,
    ordinal INT UNSIGNED NOT NULL CHECK (ordinal > 0),
    relative_path TEXT NOT NULL,
    path_key BINARY(32) GENERATED ALWAYS AS (UNHEX(SHA2(relative_path,256))) STORED,
    sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    original_bytes LONGBLOB NOT NULL,
    PRIMARY KEY (batch_id, ordinal),
    UNIQUE KEY one_source_per_batch (batch_id, path_key),
    CONSTRAINT approved_materials_batch FOREIGN KEY (batch_id) REFERENCES approved_batches (batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TRIGGER approved_batches_no_update BEFORE UPDATE ON approved_batches
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approved batches are immutable';
CREATE TRIGGER approved_batches_no_delete BEFORE DELETE ON approved_batches
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approved batches are immutable';
CREATE TRIGGER approved_materials_no_update BEFORE UPDATE ON approved_materials
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approved material snapshots are immutable';
CREATE TRIGGER approved_materials_no_delete BEFORE DELETE ON approved_materials
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approved material snapshots are immutable';

DELIMITER $$
CREATE TRIGGER approved_materials_limit_insert BEFORE INSERT ON approved_materials
    FOR EACH ROW
    BEGIN
        IF NEW.ordinal > (SELECT material_count FROM approved_batches WHERE batch_id = NEW.batch_id) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Approved batch is already fixed';
        END IF;
    END$$
DELIMITER ;
