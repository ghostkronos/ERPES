using ERPES.ControlTower.Core.Entities;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Infrastructure.Data;

/// <summary>Schema upgrades, baseline seed and reset for both SQLite and PostgreSQL.</summary>
public static class DbInitializer
{
    /// <summary>Creates the schema, upgrades older databases and seeds an empty one.</summary>
    public static void Initialize(ApplicationDbContext context)
    {
        // Create missing tables, then bring older databases up to date.
        context.Database.EnsureCreated();
        EnsureUserTable(context);
        EnsureTravelSchema(context);
        EnsureEventSchema(context);
        EnsureWorkforceSchema(context);
        EnsureSessionKeyTable(context);

        // Seed only an empty database; an existing one is changed through reset.
        if (context.Plants.Any())
        {
            return;
        }

        SeedBaselineData(context);
    }

    // EnsureCreated() never adds tables to an existing database.
    private static void EnsureUserTable(ApplicationDbContext context)
    {
        if (context.Database.IsSqlite())
        {
            // Local zero-config databases are upgraded in place; no data is touched.
            context.Database.ExecuteSqlRaw("""
                CREATE TABLE IF NOT EXISTS "AppUsers" (
                    "Id" INTEGER NOT NULL CONSTRAINT "PK_AppUsers" PRIMARY KEY AUTOINCREMENT,
                    "Email" TEXT NOT NULL,
                    "FullName" TEXT NOT NULL,
                    "PasswordHash" TEXT NOT NULL,
                    "Role" TEXT NOT NULL,
                    "SecurityStamp" TEXT NOT NULL,
                    "CreatedAt" TEXT NOT NULL
                );
                """);
            context.Database.ExecuteSqlRaw(
                """CREATE UNIQUE INDEX IF NOT EXISTS "IX_AppUsers_Email" ON "AppUsers" ("Email");""");
            context.Database.ExecuteSqlRaw("""
                CREATE TABLE IF NOT EXISTS "AuditEntries" (
                    "Id" INTEGER NOT NULL CONSTRAINT "PK_AuditEntries" PRIMARY KEY AUTOINCREMENT,
                    "CreatedAt" TEXT NOT NULL,
                    "UserId" INTEGER NULL,
                    "UserName" TEXT NOT NULL,
                    "Action" TEXT NOT NULL,
                    "OrderType" TEXT NULL,
                    "OrderId" INTEGER NULL,
                    "Summary" TEXT NOT NULL,
                    "Reason" TEXT NULL
                );
                """);
        }
        // PostgreSQL: check only, never alter.
        else if (context.Database.IsNpgsql())
        {
            // The live schema is never altered here (run supabase_migration.sql). If the table exists,
            // keep password hashes away from Supabase's public REST roles. Fails fast if it is missing.
            context.Database.ExecuteSqlRaw("""
                DO $$
                BEGIN
                    IF to_regclass('public."AppUsers"') IS NULL OR to_regclass('public."AuditEntries"') IS NULL THEN
                        RAISE EXCEPTION 'Table "AppUsers" or "AuditEntries" is missing. Run Infrastructure/Data/supabase_migration.sql.';
                    END IF;
                    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                        REVOKE ALL ON TABLE public."AppUsers", public."AuditEntries" FROM anon;
                    END IF;
                    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                        REVOKE ALL ON TABLE public."AppUsers", public."AuditEntries" FROM authenticated;
                    END IF;
                END $$;
                """);
        }
    }

    // Demo clock and journey times. The live schema is only checked, never altered.
    private static void EnsureTravelSchema(ApplicationDbContext context)
    {
        if (context.Database.IsSqlite())
        {
            using var transaction = context.Database.BeginTransaction();
            context.Database.ExecuteSqlRaw("""
                CREATE TABLE IF NOT EXISTS "SimulationStates" (
                    "Id" INTEGER NOT NULL CONSTRAINT "PK_SimulationStates" PRIMARY KEY AUTOINCREMENT,
                    "AnchorRealUtc" TEXT NOT NULL,
                    "AnchorSimUtc" TEXT NOT NULL,
                    "Speed" INTEGER NOT NULL
                );
                """);
            // Probe a new column to see whether the upgrade already ran.
            var upgraded = context.Database
                .SqlQueryRaw<int>("""SELECT COUNT(*) AS "Value" FROM pragma_table_info('MaterialTransferOrders') WHERE name = 'ArrivesAt'""")
                .AsEnumerable().Single() > 0;
            if (!upgraded)
            {
                context.Database.ExecuteSqlRaw("""
                    ALTER TABLE "MaterialTransferOrders" ADD COLUMN "DepartedAt" TEXT NULL;
                    ALTER TABLE "MaterialTransferOrders" ADD COLUMN "ArrivesAt" TEXT NULL;
                    ALTER TABLE "WorkerTransferOrders" ADD COLUMN "DepartedAt" TEXT NULL;
                    ALTER TABLE "WorkerTransferOrders" ADD COLUMN "ArrivesAt" TEXT NULL;
                    """);
                // These shipments credited their destination when they were approved.
                context.Database.ExecuteSqlRaw(
                    """UPDATE "MaterialTransferOrders" SET "Status" = 'Delivered' WHERE "Status" = 'InTransit'""");
            }
            transaction.Commit();
        }
        // PostgreSQL: fail fast when the migration script has not been run.
        else if (context.Database.IsNpgsql())
        {
            context.Database.ExecuteSqlRaw("""
                DO $$
                BEGIN
                    IF to_regclass('public."SimulationStates"') IS NULL OR NOT EXISTS (
                        SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                            AND table_name = 'MaterialTransferOrders' AND column_name = 'ArrivesAt') THEN
                        RAISE EXCEPTION 'Demo clock schema is missing. Run Infrastructure/Data/supabase_migration.sql.';
                    END IF;
                    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                        REVOKE ALL ON TABLE public."SimulationStates" FROM anon;
                    END IF;
                    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                        REVOKE ALL ON TABLE public."SimulationStates" FROM authenticated;
                    END IF;
                END $$;
                """);
        }
    }

    // Hold windows and the automatic-event switch. The live schema is only checked, never altered.
    private static void EnsureEventSchema(ApplicationDbContext context)
    {
        if (context.Database.IsSqlite())
        {
            using var transaction = context.Database.BeginTransaction();
            // Add each missing column once.
            if (!HasColumn(context, "SimulationStates", "AutoEvents"))
            {
                context.Database.ExecuteSqlRaw(
                    """ALTER TABLE "SimulationStates" ADD COLUMN "AutoEvents" INTEGER NOT NULL DEFAULT 0;""");
            }
            if (!HasColumn(context, "ExternalTelemetryAlerts", "HoldUntil"))
            {
                context.Database.ExecuteSqlRaw("""
                    ALTER TABLE "ExternalTelemetryAlerts" ADD COLUMN "LocationCode" TEXT NULL;
                    ALTER TABLE "ExternalTelemetryAlerts" ADD COLUMN "HoldFrom" TEXT NULL;
                    ALTER TABLE "ExternalTelemetryAlerts" ADD COLUMN "HoldUntil" TEXT NULL;
                    """);
            }
            transaction.Commit();
        }
        // PostgreSQL: all four event columns must exist.
        else if (context.Database.IsNpgsql())
        {
            context.Database.ExecuteSqlRaw("""
                DO $$
                BEGIN
                    IF (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'public' AND (
                            (table_name = 'SimulationStates' AND column_name = 'AutoEvents') OR
                            (table_name = 'ExternalTelemetryAlerts'
                                AND column_name IN ('LocationCode', 'HoldFrom', 'HoldUntil')))) < 4 THEN
                        RAISE EXCEPTION 'Event schema is missing. Run Infrastructure/Data/supabase_migration.sql.';
                    END IF;
                END $$;
                """);
        }
    }

    // SQLite column probe via pragma_table_info.
    private static bool HasColumn(ApplicationDbContext context, string table, string column) => context.Database
        .SqlQueryRaw<int>("""SELECT COUNT(*) AS "Value" FROM pragma_table_info({0}) WHERE name = {1}""", table, column)
        .AsEnumerable().Single() > 0;

    // Rest periods and the arrival step of staff orders. The live schema is only checked, never altered.
    private static void EnsureWorkforceSchema(ApplicationDbContext context)
    {
        if (context.Database.IsSqlite())
        {
            using var transaction = context.Database.BeginTransaction();
            // Upgrade once: add the column and settle in-flight staff orders from the old release.
            if (!HasColumn(context, "Workers", "RestUntil"))
            {
                context.Database.ExecuteSqlRaw("""ALTER TABLE "Workers" ADD COLUMN "RestUntil" TEXT NULL;""");
                // These workers were counted at their destination when they were sent.
                context.Database.ExecuteSqlRaw(
                    """UPDATE "WorkerTransferOrders" SET "Status" = 'OnSite' WHERE "Status" = 'InTransit'""");
                context.Database.ExecuteSqlRaw(
                    """UPDATE "Workers" SET "Status" = 'OnAssignment' WHERE "Status" = 'InTransit'""");
            }
            transaction.Commit();
        }
        // PostgreSQL: the RestUntil column must exist.
        else if (context.Database.IsNpgsql())
        {
            context.Database.ExecuteSqlRaw("""
                DO $$
                BEGIN
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                            AND table_name = 'Workers' AND column_name = 'RestUntil') THEN
                        RAISE EXCEPTION 'Workforce schema is missing. Run Infrastructure/Data/supabase_migration.sql.';
                    END IF;
                END $$;
                """);
        }

        // The previous release counted a sent worker at the target at once and set no arrival time; it may
        // have written such orders after the upgrade above. Every order sent now has an arrival time.
        // Idempotent; both updates share one transaction.
        using var conversion = context.Database.BeginTransaction();
        context.Database.ExecuteSqlRaw("""
            UPDATE "Workers" SET "Status" = 'OnAssignment' WHERE "Status" = 'InTransit' AND "Id" IN (
                SELECT "WorkerId" FROM "WorkerTransferOrders" WHERE "Status" = 'InTransit' AND "ArrivesAt" IS NULL)
            """);
        context.Database.ExecuteSqlRaw(
            """UPDATE "WorkerTransferOrders" SET "Status" = 'OnSite' WHERE "Status" = 'InTransit' AND "ArrivesAt" IS NULL""");
        conversion.Commit();
    }

    // Cookie keys. A missing table only costs sign-ins on restart, so PostgreSQL startup does not fail for it.
    private static void EnsureSessionKeyTable(ApplicationDbContext context)
    {
        if (context.Database.IsSqlite())
        {
            context.Database.ExecuteSqlRaw("""
                CREATE TABLE IF NOT EXISTS "SessionKeys" (
                    "Id" INTEGER NOT NULL CONSTRAINT "PK_SessionKeys" PRIMARY KEY AUTOINCREMENT,
                    "FriendlyName" TEXT NOT NULL,
                    "Xml" TEXT NOT NULL
                );
                """);
        }
        else if (context.Database.IsNpgsql())
        {
            // Whoever reads these keys can forge a session.
            context.Database.ExecuteSqlRaw("""
                DO $$
                BEGIN
                    IF to_regclass('public."SessionKeys"') IS NULL THEN RETURN; END IF;
                    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
                        REVOKE ALL ON TABLE public."SessionKeys" FROM anon;
                    END IF;
                    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
                        REVOKE ALL ON TABLE public."SessionKeys" FROM authenticated;
                    END IF;
                END $$;
                """);
        }
    }

    // Seeds plants A-C, their stock and staff, then ExpansionSeed (D-H) and the KPI row.
    private static void SeedBaselineData(ApplicationDbContext context)
    {

        // Plants use explicit ids 1-3; B and C hold surplus staff for mobility.
        var plantA = new Plant
        {
            Id = 1,
            Code = "PLANT-A",
            Name = "Tesis A — Kocaeli Otomotiv Montaj",
            City = "Kocaeli (Gebze)",
            Latitude = 40.8028,
            Longitude = 29.4307,
            ActiveCapacityPercent = 108.5,
            RequiredWorkerCount = 12,
            CurrentWorkerCount = 12,
            Status = "Warning"
        };

        var plantB = new Plant
        {
            Id = 2,
            Code = "PLANT-B",
            Name = "Tesis B — Bursa Güç Aktarma & Bileşen",
            City = "Bursa (Nilüfer)",
            Latitude = 40.2110,
            Longitude = 28.9320,
            ActiveCapacityPercent = 64.0,
            RequiredWorkerCount = 9,
            CurrentWorkerCount = 13, // +4 surplus workers ready for mobility
            Status = "Normal"
        };

        var plantC = new Plant
        {
            Id = 3,
            Code = "PLANT-C",
            Name = "Tesis C — İzmir Sensör & Elektronik",
            City = "İzmir (Çiğli)",
            Latitude = 38.5020,
            Longitude = 27.0250,
            ActiveCapacityPercent = 76.0,
            RequiredWorkerCount = 7,
            CurrentWorkerCount = 10, // +3 surplus workers ready for mobility
            Status = "Normal"
        };

        // Save plants first so stock and workers can reference their ids.
        context.Plants.AddRange(plantA, plantB, plantC);
        context.SaveChanges();

        // Stock per plant: quantity, safety threshold, daily consumption.
        var inventory = new List<InventoryItem>
        {
            new InventoryItem
            {
                PlantId = plantA.Id,
                MaterialCode = "CHIP-MCU-AUTO",
                MaterialName = "Otomotiv Mikrodenetleyici Çip (32-Bit)",
                Quantity = 400,
                SafetyStockThreshold = 300,
                DailyConsumptionRate = 200,
                Unit = "Adet"
            },
            new InventoryItem
            {
                PlantId = plantA.Id,
                MaterialCode = "STEEL-COIL-S2",
                MaterialName = "Yüksek Dayanımlı Rulo Sac (Gövde)",
                Quantity = 2800,
                SafetyStockThreshold = 1000,
                DailyConsumptionRate = 300,
                Unit = "Kg"
            },
            new InventoryItem
            {
                PlantId = plantA.Id,
                MaterialCode = "SENSOR-LIDAR-F2",
                MaterialName = "ADAS Ön LiDAR & Radar Kiti",
                Quantity = 180,
                SafetyStockThreshold = 200,
                DailyConsumptionRate = 90,
                Unit = "Adet"
            },
            new InventoryItem
            {
                PlantId = plantB.Id,
                MaterialCode = "CHIP-MCU-AUTO",
                MaterialName = "Otomotiv Mikrodenetleyici Çip (32-Bit)",
                Quantity = 1850,
                SafetyStockThreshold = 400,
                DailyConsumptionRate = 80,
                Unit = "Adet"
            },
            new InventoryItem
            {
                PlantId = plantB.Id,
                MaterialCode = "GEAR-BOX-EV",
                MaterialName = "Elektrikli Araç Şanzıman Modülü",
                Quantity = 540,
                SafetyStockThreshold = 150,
                DailyConsumptionRate = 40,
                Unit = "Adet"
            },
            new InventoryItem
            {
                PlantId = plantB.Id,
                MaterialCode = "STEEL-COIL-S2",
                MaterialName = "Yüksek Dayanımlı Rulo Sac (Gövde)",
                Quantity = 4200,
                SafetyStockThreshold = 900,
                DailyConsumptionRate = 180,
                Unit = "Kg"
            },
            new InventoryItem
            {
                PlantId = plantC.Id,
                MaterialCode = "CHIP-MCU-AUTO",
                MaterialName = "Otomotiv Mikrodenetleyici Çip (32-Bit)",
                Quantity = 920,
                SafetyStockThreshold = 250,
                DailyConsumptionRate = 45,
                Unit = "Adet"
            },
            new InventoryItem
            {
                PlantId = plantC.Id,
                MaterialCode = "SENSOR-LIDAR-F2",
                MaterialName = "ADAS Ön LiDAR & Radar Kiti",
                Quantity = 1150,
                SafetyStockThreshold = 300,
                DailyConsumptionRate = 75,
                Unit = "Adet"
            }
        };

        context.InventoryItems.AddRange(inventory);
        context.SaveChanges();

        // Staff per plant; plant head counts must equal these rows.
        var workers = new List<Worker>
        {
            // =====================================================
            // PLANT A (KOCAELİ) — 12 KAYITLI UZMAN (CurrentWorkerCount = 12)
            // =====================================================
            new Worker { FullName = "Kemal Aksoy", EmployeeCode = "EMP-KOC-201", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "Montaj Başteknisyeni", SkillScore = 98, IsMobilityAccepted = false, MobilityAllowanceRate = 0, Status = "Active" },
            new Worker { FullName = "Deniz Aydın", EmployeeCode = "EMP-KOC-202", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "Robotik Kaynak Teknisyeni", SkillScore = 92, IsMobilityAccepted = true, MobilityAllowanceRate = 115, Status = "Active" },
            new Worker { FullName = "Murat Çelik", EmployeeCode = "EMP-KOC-203", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "CNC Operatörü", SkillScore = 90, IsMobilityAccepted = true, MobilityAllowanceRate = 110, Status = "Active" },
            new Worker { FullName = "Ayşe Güneş", EmployeeCode = "EMP-KOC-204", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "Kalite Güvence Uzmanı", SkillScore = 94, IsMobilityAccepted = true, MobilityAllowanceRate = 120, Status = "Active" },
            new Worker { FullName = "Fatih Özdemir", EmployeeCode = "EMP-KOC-205", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "PLC & Otomasyon Uzmanı", SkillScore = 95, IsMobilityAccepted = true, MobilityAllowanceRate = 130, Status = "Active" },
            new Worker { FullName = "Seda Korkmaz", EmployeeCode = "EMP-KOC-206", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "Elektronik SMD Teknisyeni", SkillScore = 89, IsMobilityAccepted = false, MobilityAllowanceRate = 0, Status = "Active" },
            new Worker { FullName = "Kaan Yavuz", EmployeeCode = "EMP-KOC-207", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "Robotik Kaynak Teknisyeni", SkillScore = 88, IsMobilityAccepted = true, MobilityAllowanceRate = 105, Status = "Active" },
            new Worker { FullName = "Büşra Erdoğan", EmployeeCode = "EMP-KOC-208", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "Kalite Güvence Uzmanı", SkillScore = 91, IsMobilityAccepted = true, MobilityAllowanceRate = 115, Status = "Active" },
            new Worker { FullName = "Ömer Faruk Şen", EmployeeCode = "EMP-KOC-209", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "CNC Operatörü", SkillScore = 87, IsMobilityAccepted = false, MobilityAllowanceRate = 0, Status = "Active" },
            new Worker { FullName = "Tuğba Yalçın", EmployeeCode = "EMP-KOC-210", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "Lojistik & Depo Operatörü", SkillScore = 93, IsMobilityAccepted = true, MobilityAllowanceRate = 100, Status = "Active" },
            new Worker { FullName = "Cihan Kurt", EmployeeCode = "EMP-KOC-211", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "Robotik Kaynak Teknisyeni", SkillScore = 86, IsMobilityAccepted = false, MobilityAllowanceRate = 0, Status = "Active" },
            new Worker { FullName = "Volkan Taş", EmployeeCode = "EMP-KOC-212", HomePlantId = plantA.Id, CurrentPlantId = plantA.Id, RoleOrSkill = "PLC & Otomasyon Uzmanı", SkillScore = 92, IsMobilityAccepted = true, MobilityAllowanceRate = 125, Status = "Active" },

            // =====================================================
            // PLANT B (BURSA) — 13 KAYITLI UZMAN (CurrentWorkerCount = 13, Required = 9)
            // =====================================================
            new Worker { FullName = "Ahmet Yılmaz", EmployeeCode = "EMP-BUR-101", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "CNC Operatörü", SkillScore = 96, IsMobilityAccepted = true, MobilityAllowanceRate = 110, Status = "Active" },
            new Worker { FullName = "Mehmet Kaya", EmployeeCode = "EMP-BUR-102", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "Robotik Kaynak Teknisyeni", SkillScore = 93, IsMobilityAccepted = true, MobilityAllowanceRate = 105, Status = "Active" },
            new Worker { FullName = "Burak Demir", EmployeeCode = "EMP-BUR-103", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "CNC Operatörü", SkillScore = 91, IsMobilityAccepted = true, MobilityAllowanceRate = 95, Status = "Active" },
            new Worker { FullName = "Ali Öztürk", EmployeeCode = "EMP-BUR-104", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "CNC Operatörü", SkillScore = 89, IsMobilityAccepted = true, MobilityAllowanceRate = 90, Status = "Active" },
            new Worker { FullName = "Canan Yıldız", EmployeeCode = "EMP-BUR-105", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "Kalite Güvence Uzmanı", SkillScore = 97, IsMobilityAccepted = true, MobilityAllowanceRate = 125, Status = "Active" },
            new Worker { FullName = "Serkan Polat", EmployeeCode = "EMP-BUR-106", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "PLC & Otomasyon Uzmanı", SkillScore = 95, IsMobilityAccepted = true, MobilityAllowanceRate = 130, Status = "Active" },
            new Worker { FullName = "Emre Çetin", EmployeeCode = "EMP-BUR-107", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "CNC Operatörü", SkillScore = 91, IsMobilityAccepted = false, MobilityAllowanceRate = 0, Status = "Active" },
            new Worker { FullName = "Derya Aktaş", EmployeeCode = "EMP-BUR-108", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "Elektronik SMD Teknisyeni", SkillScore = 92, IsMobilityAccepted = true, MobilityAllowanceRate = 115, Status = "Active" },
            new Worker { FullName = "Sinan Bozkurt", EmployeeCode = "EMP-BUR-109", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "Robotik Kaynak Teknisyeni", SkillScore = 90, IsMobilityAccepted = true, MobilityAllowanceRate = 105, Status = "Active" },
            new Worker { FullName = "Pınar Kaplan", EmployeeCode = "EMP-BUR-110", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "Kalite Güvence Uzmanı", SkillScore = 88, IsMobilityAccepted = true, MobilityAllowanceRate = 110, Status = "Active" },
            new Worker { FullName = "Yusuf Uysal", EmployeeCode = "EMP-BUR-111", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "PLC & Otomasyon Uzmanı", SkillScore = 93, IsMobilityAccepted = true, MobilityAllowanceRate = 120, Status = "Active" },
            new Worker { FullName = "Merve Sarı", EmployeeCode = "EMP-BUR-112", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "Lojistik & Depo Operatörü", SkillScore = 87, IsMobilityAccepted = false, MobilityAllowanceRate = 0, Status = "Active" },
            new Worker { FullName = "Oğuzhan Tekin", EmployeeCode = "EMP-BUR-113", HomePlantId = plantB.Id, CurrentPlantId = plantB.Id, RoleOrSkill = "Robotik Kaynak Teknisyeni", SkillScore = 89, IsMobilityAccepted = true, MobilityAllowanceRate = 100, Status = "Active" },

            // =====================================================
            // PLANT C (İZMİR) — 10 KAYITLI UZMAN (CurrentWorkerCount = 10, Required = 7)
            // =====================================================
            new Worker { FullName = "Selin Koç", EmployeeCode = "EMP-IZM-301", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "Elektronik SMD Teknisyeni", SkillScore = 96, IsMobilityAccepted = true, MobilityAllowanceRate = 120, Status = "Active" },
            new Worker { FullName = "Gökhan Arslan", EmployeeCode = "EMP-IZM-302", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "CNC Operatörü", SkillScore = 92, IsMobilityAccepted = true, MobilityAllowanceRate = 105, Status = "Active" },
            new Worker { FullName = "Zeynep Şahin", EmployeeCode = "EMP-IZM-303", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "Kalite Güvence Uzmanı", SkillScore = 94, IsMobilityAccepted = true, MobilityAllowanceRate = 115, Status = "Active" },
            new Worker { FullName = "Hakan Doğan", EmployeeCode = "EMP-IZM-304", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "Elektronik SMD Teknisyeni", SkillScore = 85, IsMobilityAccepted = false, MobilityAllowanceRate = 0, Status = "Active" },
            new Worker { FullName = "Tolga Güler", EmployeeCode = "EMP-IZM-305", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "PLC & Otomasyon Uzmanı", SkillScore = 95, IsMobilityAccepted = true, MobilityAllowanceRate = 125, Status = "Active" },
            new Worker { FullName = "Ebru Karaca", EmployeeCode = "EMP-IZM-306", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "Robotik Kaynak Teknisyeni", SkillScore = 91, IsMobilityAccepted = true, MobilityAllowanceRate = 110, Status = "Active" },
            new Worker { FullName = "Barış Tunç", EmployeeCode = "EMP-IZM-307", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "CNC Operatörü", SkillScore = 89, IsMobilityAccepted = true, MobilityAllowanceRate = 100, Status = "Active" },
            new Worker { FullName = "Gamze Avcı", EmployeeCode = "EMP-IZM-308", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "Elektronik SMD Teknisyeni", SkillScore = 93, IsMobilityAccepted = true, MobilityAllowanceRate = 115, Status = "Active" },
            new Worker { FullName = "Uğur Akın", EmployeeCode = "EMP-IZM-309", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "Kalite Güvence Uzmanı", SkillScore = 88, IsMobilityAccepted = false, MobilityAllowanceRate = 0, Status = "Active" },
            new Worker { FullName = "Nilüfer Sezer", EmployeeCode = "EMP-IZM-310", HomePlantId = plantC.Id, CurrentPlantId = plantC.Id, RoleOrSkill = "PLC & Otomasyon Uzmanı", SkillScore = 90, IsMobilityAccepted = true, MobilityAllowanceRate = 120, Status = "Active" }
        };

        // Plants D-H are seeded separately.
        context.Workers.AddRange(workers);
        ExpansionSeed.Add(context);

        // Initial KPI row; later values are derived from stored records.
        var kpi = new OperationalKpi
        {
            OtifPercent = 100,
            AverageTimeToSurviveDays = 2.0,
            MultiPlantWorkloadVariance = 44.5,
            TotalAvoidedPenaltyEur = 0,
            TotalEmergencyLogisticsCostEur = 0,
            ActiveCrisisCount = 0,
            MobileWorkersDeployed = 0,
            UpdatedAt = DateTime.UtcNow
        };

        context.OperationalKpis.Add(kpi);
        context.SaveChanges();

        // Advance PostgreSQL SERIAL sequence past the explicit Plant IDs
        if (context.Database.IsNpgsql())
        {
            context.Database.ExecuteSqlRaw(
                "SELECT setval(pg_get_serial_sequence('\"Plants\"', 'Id'), COALESCE((SELECT MAX(\"Id\") FROM \"Plants\"), 1));");
        }
    }

    /// <summary>Wipes all domain data and reseeds in one transaction; users and audit log are kept.</summary>
    public static void ResetToBaseline(ApplicationDbContext context, AuditEntry auditEntry, SimulationState clock)
    {
        using var transaction = context.Database.BeginTransaction();

        // Delete child/dependent tables first before parent Plants
        context.ExternalTelemetryAlerts.ExecuteDelete();
        context.WorkerTransferOrders.ExecuteDelete();
        context.MaterialTransferOrders.ExecuteDelete();
        context.OperationalKpis.ExecuteDelete();
        context.Workers.ExecuteDelete();
        context.InventoryItems.ExecuteDelete();
        context.Plants.ExecuteDelete();
        context.SimulationStates.ExecuteDelete();
        // Drop stale tracked entities before reseeding.
        context.ChangeTracker.Clear();

        SeedBaselineData(context);
        context.SimulationStates.Add(clock);
        context.AuditEntries.Add(auditEntry);
        context.SaveChanges();
        transaction.Commit();
    }
}
