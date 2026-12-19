-- =============================================================================
-- ERPES OPERASYON KULESİ — SUPABASE (POSTGRESQL) TAM VERİTABANI ŞEMASI & SEED
-- Bu SQL betiğini Supabase Dashboard -> SQL Editor ekranına yapıştırıp "Run" 
-- diyerek tüm tabloları, indeksleri ve başlangıç verilerini oluşturabilirsiniz.
-- =============================================================================

-- 1. PLANTS (ÜRETİM TESİSLERİ)
CREATE TABLE IF NOT EXISTS "Plants" (
    "Id" SERIAL PRIMARY KEY,
    "Name" VARCHAR(150) NOT NULL,
    "Code" VARCHAR(32) NOT NULL UNIQUE,
    "City" VARCHAR(100) NOT NULL,
    "Latitude" DOUBLE PRECISION NOT NULL,
    "Longitude" DOUBLE PRECISION NOT NULL,
    "ActiveCapacityPercent" DOUBLE PRECISION NOT NULL DEFAULT 80.0,
    "RequiredWorkerCount" INTEGER NOT NULL DEFAULT 30,
    "CurrentWorkerCount" INTEGER NOT NULL DEFAULT 30,
    "Status" VARCHAR(32) NOT NULL DEFAULT 'Normal'
);

-- 2. INVENTORY ITEMS (TAMPON STOKLAR)
CREATE TABLE IF NOT EXISTS "InventoryItems" (
    "Id" SERIAL PRIMARY KEY,
    "PlantId" INTEGER NOT NULL REFERENCES "Plants"("Id") ON DELETE CASCADE,
    "MaterialCode" VARCHAR(64) NOT NULL,
    "MaterialName" VARCHAR(150) NOT NULL,
    "Quantity" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "SafetyStockThreshold" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "DailyConsumptionRate" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "Unit" VARCHAR(24) NOT NULL DEFAULT 'Adet'
);

-- 3. WORKERS (PERSONEL & MOBİLİTE HAVUZU)
CREATE TABLE IF NOT EXISTS "Workers" (
    "Id" SERIAL PRIMARY KEY,
    "FullName" VARCHAR(120) NOT NULL,
    "EmployeeCode" VARCHAR(32) NOT NULL UNIQUE,
    "HomePlantId" INTEGER NOT NULL REFERENCES "Plants"("Id") ON DELETE RESTRICT,
    "CurrentPlantId" INTEGER NOT NULL REFERENCES "Plants"("Id") ON DELETE RESTRICT,
    "RoleOrSkill" VARCHAR(100) NOT NULL,
    "SkillScore" INTEGER NOT NULL CHECK ("SkillScore" BETWEEN 0 AND 100),
    "IsMobilityAccepted" BOOLEAN NOT NULL DEFAULT FALSE,
    "MobilityAllowanceRate" NUMERIC(12, 2) NOT NULL DEFAULT 0,
    "Status" VARCHAR(32) NOT NULL DEFAULT 'Active'
);

-- 4. WORKER TRANSFER ORDERS (İŞÇİ YÖNLENDİRME EMİRLERİ)
CREATE TABLE IF NOT EXISTS "WorkerTransferOrders" (
    "Id" SERIAL PRIMARY KEY,
    "WorkerId" INTEGER NOT NULL REFERENCES "Workers"("Id") ON DELETE CASCADE,
    "FromPlantId" INTEGER NOT NULL REFERENCES "Plants"("Id") ON DELETE RESTRICT,
    "ToPlantId" INTEGER NOT NULL REFERENCES "Plants"("Id") ON DELETE RESTRICT,
    "Reason" TEXT NOT NULL,
    "StartDate" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "EndDate" TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
    "CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "EstimatedCost" NUMERIC(12, 2) NOT NULL DEFAULT 0,
    "PreventedPenaltyAmount" NUMERIC(12, 2) NOT NULL DEFAULT 0,
    "Status" VARCHAR(32) NOT NULL DEFAULT 'Proposed'
);

-- 5. MATERIAL TRANSFER ORDERS (STOK REBALANCING EMİRLERİ)
CREATE TABLE IF NOT EXISTS "MaterialTransferOrders" (
    "Id" SERIAL PRIMARY KEY,
    "MaterialCode" VARCHAR(64) NOT NULL,
    "MaterialName" VARCHAR(150) NOT NULL,
    "Quantity" DOUBLE PRECISION NOT NULL,
    "Unit" VARCHAR(24) NOT NULL DEFAULT 'Adet',
    "FromPlantId" INTEGER NOT NULL REFERENCES "Plants"("Id") ON DELETE RESTRICT,
    "ToPlantId" INTEGER NOT NULL REFERENCES "Plants"("Id") ON DELETE RESTRICT,
    "TransportMode" VARCHAR(50) NOT NULL DEFAULT 'ExpressTruck',
    "EstimatedCost" NUMERIC(12, 2) NOT NULL DEFAULT 0,
    "PreventedPenaltyAmount" NUMERIC(12, 2) NOT NULL DEFAULT 0,
    "Status" VARCHAR(32) NOT NULL DEFAULT 'Proposed',
    "CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. EXTERNAL TELEMETRY ALERTS (LOJİSTİK & ÜRETİM KRİZ UYARILARI)
CREATE TABLE IF NOT EXISTS "ExternalTelemetryAlerts" (
    "Id" SERIAL PRIMARY KEY,
    "SourceType" VARCHAR(64) NOT NULL,
    "EventType" VARCHAR(64) NOT NULL,
    "TransportCode" VARCHAR(64),
    "Origin" VARCHAR(120),
    "Destination" VARCHAR(120),
    "TargetPlantId" INTEGER REFERENCES "Plants"("Id") ON DELETE SET NULL,
    "MaterialCode" VARCHAR(64),
    "DelayHours" INTEGER NOT NULL DEFAULT 0,
    "Severity" VARCHAR(32) NOT NULL DEFAULT 'High',
    "Title" VARCHAR(200) NOT NULL,
    "Description" TEXT NOT NULL,
    "ActionSuggestion" TEXT NOT NULL,
    "RiskPenaltyAmount" NUMERIC(12, 2) NOT NULL DEFAULT 0,
    "AssociatedMaterialTransferOrderId" INTEGER,
    "AssociatedWorkerTransferOrderId" INTEGER,
    "IsResolved" BOOLEAN NOT NULL DEFAULT FALSE,
    "CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. OPERATIONAL KPIS (KULE PERFORMANS GÖSTERGELERİ)
CREATE TABLE IF NOT EXISTS "OperationalKpis" (
    "Id" SERIAL PRIMARY KEY,
    "OtifPercent" DOUBLE PRECISION NOT NULL DEFAULT 98.4,
    "AverageTimeToSurviveDays" DOUBLE PRECISION NOT NULL DEFAULT 2.0,
    "MultiPlantWorkloadVariance" DOUBLE PRECISION NOT NULL DEFAULT 44.5,
    "TotalAvoidedPenaltyEur" NUMERIC(14, 2) NOT NULL DEFAULT 0,
    "TotalEmergencyLogisticsCostEur" NUMERIC(14, 2) NOT NULL DEFAULT 0,
    "ActiveCrisisCount" INTEGER NOT NULL DEFAULT 0,
    "MobileWorkersDeployed" INTEGER NOT NULL DEFAULT 0,
    "UpdatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. APP USERS (GİRİŞ HESAPLARI)
CREATE TABLE IF NOT EXISTS "AppUsers" (
    "Id" SERIAL PRIMARY KEY,
    "Email" VARCHAR(200) NOT NULL,
    "FullName" VARCHAR(120) NOT NULL,
    "PasswordHash" TEXT NOT NULL,
    "Role" VARCHAR(32) NOT NULL DEFAULT 'Viewer',
    "SecurityStamp" VARCHAR(64) NOT NULL,
    "CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Unique e-mail; registration relies on it to resolve races.
CREATE UNIQUE INDEX IF NOT EXISTS "IX_AppUsers_Email" ON "AppUsers" ("Email");

-- Parola özetleri Supabase'in herkese açık REST API'sinden okunamasın.
-- Uygulama tablo sahibi (postgres) olarak bağlandığı için etkilenmez.
-- Revoke public REST API access to the password table (idempotent).
-- Same revoke for the audit log.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON TABLE public."AppUsers" FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON TABLE public."AppUsers" FROM authenticated;
    END IF;
END $$;

-- 9. AUDIT ENTRIES (İŞLEM KAYDI: kim, neyi, ne zaman, neden)
CREATE TABLE IF NOT EXISTS "AuditEntries" (
    "Id" SERIAL PRIMARY KEY,
    "CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "UserId" INTEGER NULL,
    "UserName" VARCHAR(120) NOT NULL,
    "Action" VARCHAR(40) NOT NULL,
    "OrderType" VARCHAR(16) NULL,
    "OrderId" INTEGER NULL,
    "Summary" TEXT NOT NULL,
    "Reason" VARCHAR(300) NULL
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON TABLE public."AuditEntries" FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON TABLE public."AuditEntries" FROM authenticated;
    END IF;
END $$;

-- 9b. DEMO SAATİ VE YOLCULUK ZAMANLARI
CREATE TABLE IF NOT EXISTS "SimulationStates" (
    "Id" SERIAL PRIMARY KEY,
    "AnchorRealUtc" TIMESTAMPTZ NOT NULL,
    "AnchorSimUtc" TIMESTAMPTZ NOT NULL,
    "Speed" INTEGER NOT NULL
);
-- Journey timestamps (demo-clock times) on both order tables.
ALTER TABLE "MaterialTransferOrders" ADD COLUMN IF NOT EXISTS "DepartedAt" TIMESTAMPTZ NULL;
ALTER TABLE "MaterialTransferOrders" ADD COLUMN IF NOT EXISTS "ArrivesAt" TIMESTAMPTZ NULL;
ALTER TABLE "WorkerTransferOrders" ADD COLUMN IF NOT EXISTS "DepartedAt" TIMESTAMPTZ NULL;
ALTER TABLE "WorkerTransferOrders" ADD COLUMN IF NOT EXISTS "ArrivesAt" TIMESTAMPTZ NULL;
-- Eski kodla onaylanan sevkiyatların stoku onay anında eklenmişti.
-- Old code credited stock at approval, so those shipments count as delivered.
UPDATE "MaterialTransferOrders" SET "Status" = 'Delivered' WHERE "Status" = 'InTransit' AND "ArrivesAt" IS NULL;

-- 9c. KONUMA BAĞLI BEKLEMELER VE OTOMATİK OLAYLAR
-- Hold window columns and the random-event switch.
ALTER TABLE "ExternalTelemetryAlerts" ADD COLUMN IF NOT EXISTS "LocationCode" VARCHAR(40) NULL;
ALTER TABLE "ExternalTelemetryAlerts" ADD COLUMN IF NOT EXISTS "HoldFrom" TIMESTAMPTZ NULL;
ALTER TABLE "ExternalTelemetryAlerts" ADD COLUMN IF NOT EXISTS "HoldUntil" TIMESTAMPTZ NULL;
ALTER TABLE "SimulationStates" ADD COLUMN IF NOT EXISTS "AutoEvents" BOOLEAN NOT NULL DEFAULT FALSE;

-- 9d. PERSONEL VARIŞI VE DİNLENME SÜRESİ
-- Yalnızca sütun yokken çalışır: eski kod personeli görevlendirme anında hedef tesise saymıştı.
-- Betik yeniden çalıştırıldığında yoldaki emirler değiştirilmez.
-- One-time upgrade, guarded by the missing RestUntil column.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
            AND table_name = 'Workers' AND column_name = 'RestUntil') THEN
        ALTER TABLE "Workers" ADD COLUMN "RestUntil" TIMESTAMPTZ NULL;
        UPDATE "WorkerTransferOrders" SET "Status" = 'OnSite' WHERE "Status" = 'InTransit';
        UPDATE "Workers" SET "Status" = 'OnAssignment' WHERE "Status" = 'InTransit';
    END IF;
END $$;

-- Önceki sürümün varış zamanı olmadan açtığı emirler de zaten hedef tesise sayılmıştır (tekrar çalıştırılabilir).
-- Re-runnable: orders without ArrivesAt are already counted at the target, so mark them OnSite.
UPDATE "Workers" SET "Status" = 'OnAssignment' WHERE "Status" = 'InTransit' AND "Id" IN (
    SELECT "WorkerId" FROM "WorkerTransferOrders" WHERE "Status" = 'InTransit' AND "ArrivesAt" IS NULL);
UPDATE "WorkerTransferOrders" SET "Status" = 'OnSite' WHERE "Status" = 'InTransit' AND "ArrivesAt" IS NULL;

-- 9e. OTURUM ANAHTARLARI
-- Çerez anahtarları: uygulama yeniden başlayınca oturumlar kapanmasın.
-- Cookie keys; anyone who can read them can forge a session, so access is revoked below.
CREATE TABLE IF NOT EXISTS "SessionKeys" (
    "Id" SERIAL PRIMARY KEY,
    "FriendlyName" VARCHAR(200) NOT NULL,
    "Xml" TEXT NOT NULL
);

-- 10. HERKESE AÇIK API ERİŞİMİNİ KAPAT
-- Uygulama tablo sahibi (postgres) olarak bağlanır; anon ve authenticated rollerinin
-- hiçbir tabloya erişmesi gerekmez. Sonradan açılan tablolar da otomatik açılmaz.
-- Revoke anon/authenticated privileges on all app tables, sequences and future objects.
DO $$
DECLARE
    api_role TEXT;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL ON TABLE public."Plants", public."InventoryItems", public."Workers", public."WorkerTransferOrders", public."MaterialTransferOrders", public."ExternalTelemetryAlerts", public."OperationalKpis", public."AppUsers", public."AuditEntries", public."SimulationStates", public."SessionKeys" FROM %I', api_role);
            EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', api_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', api_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', api_role);
        END IF;
    END LOOP;
END $$;

-- İNDEKSLER (LINQ Performans Optimizasyonu)
-- Supports the mobility candidate query.
CREATE INDEX IF NOT EXISTS "IX_Workers_Mobility_Skill" ON "Workers" ("IsMobilityAccepted", "Status", "RoleOrSkill", "MobilityAllowanceRate", "SkillScore" DESC);
CREATE INDEX IF NOT EXISTS "IX_Inventory_Material_Plant" ON "InventoryItems" ("MaterialCode", "PlantId");
