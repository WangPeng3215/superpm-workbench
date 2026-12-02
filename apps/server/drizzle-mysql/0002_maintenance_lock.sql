CREATE TABLE server_maintenance_lock (id INT PRIMARY KEY, CONSTRAINT server_maintenance_singleton CHECK (id=1)) ENGINE=InnoDB;
-- statement-breakpoint
INSERT INTO server_maintenance_lock (id) VALUES (1);
