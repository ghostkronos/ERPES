using ERPES.ControlTower.Core.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;

namespace ERPES.ControlTower.Infrastructure.Data;

/// <summary>EF Core context for PostgreSQL (Supabase) and the SQLite fallback.</summary>
public class ApplicationDbContext : DbContext
{
    public ApplicationDbContext(DbContextOptions<ApplicationDbContext> options)
        : base(options)
    {
    }

    // Entity sets.
    public DbSet<Plant> Plants => Set<Plant>();
    public DbSet<InventoryItem> InventoryItems => Set<InventoryItem>();
    public DbSet<Worker> Workers => Set<Worker>();
    public DbSet<WorkerTransferOrder> WorkerTransferOrders => Set<WorkerTransferOrder>();
    public DbSet<MaterialTransferOrder> MaterialTransferOrders => Set<MaterialTransferOrder>();
    public DbSet<ExternalTelemetryAlert> ExternalTelemetryAlerts => Set<ExternalTelemetryAlert>();
    public DbSet<OperationalKpi> OperationalKpis => Set<OperationalKpi>();
    public DbSet<AppUser> AppUsers => Set<AppUser>();
    public DbSet<AuditEntry> AuditEntries => Set<AuditEntry>();
    public DbSet<SimulationState> SimulationStates => Set<SimulationState>();
    public DbSet<SessionKey> SessionKeys => Set<SessionKey>();

    // All DateTime columns go through the UTC converter below.
    protected override void ConfigureConventions(ModelConfigurationBuilder configurationBuilder) =>
        configurationBuilder.Properties<DateTime>().HaveConversion<UtcDateTimeConverter>();

    // Every stored time is UTC. SQLite forgets the kind, and clients would then read it as local time.
    private sealed class UtcDateTimeConverter() : ValueConverter<DateTime, DateTime>(
        value => value.Kind == DateTimeKind.Local ? value.ToUniversalTime() : DateTime.SpecifyKind(value, DateTimeKind.Utc),
        value => DateTime.SpecifyKind(value, DateTimeKind.Utc));

    // Relationships, delete behavior and unique indexes.
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        // E-mail is unique; registration relies on it to resolve races.
        modelBuilder.Entity<AppUser>()
            .HasIndex(u => u.Email)
            .IsUnique();

        // Stock rows go with their plant; staff and orders restrict plant deletion.
        modelBuilder.Entity<InventoryItem>()
            .HasOne(i => i.Plant)
            .WithMany(p => p.InventoryItems)
            .HasForeignKey(i => i.PlantId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<Worker>()
            .HasOne(w => w.HomePlant)
            .WithMany()
            .HasForeignKey(w => w.HomePlantId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<Worker>()
            .HasOne(w => w.CurrentPlant)
            .WithMany(p => p.CurrentWorkers)
            .HasForeignKey(w => w.CurrentPlantId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<WorkerTransferOrder>()
            .HasOne(o => o.Worker)
            .WithMany()
            .HasForeignKey(o => o.WorkerId)
            .OnDelete(DeleteBehavior.Cascade);

        modelBuilder.Entity<WorkerTransferOrder>()
            .HasOne(o => o.FromPlant)
            .WithMany()
            .HasForeignKey(o => o.FromPlantId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<WorkerTransferOrder>()
            .HasOne(o => o.ToPlant)
            .WithMany()
            .HasForeignKey(o => o.ToPlantId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<MaterialTransferOrder>()
            .HasOne(o => o.FromPlant)
            .WithMany()
            .HasForeignKey(o => o.FromPlantId)
            .OnDelete(DeleteBehavior.Restrict);

        modelBuilder.Entity<MaterialTransferOrder>()
            .HasOne(o => o.ToPlant)
            .WithMany()
            .HasForeignKey(o => o.ToPlantId)
            .OnDelete(DeleteBehavior.Restrict);

        // Deleting a plant keeps its alerts, with the target cleared.
        modelBuilder.Entity<ExternalTelemetryAlert>()
            .HasOne(a => a.TargetPlant)
            .WithMany()
            .HasForeignKey(a => a.TargetPlantId)
            .OnDelete(DeleteBehavior.SetNull);

        // Mirror unique constraints from supabase_migration.sql
        modelBuilder.Entity<Plant>()
            .HasIndex(p => p.Code)
            .IsUnique();

        modelBuilder.Entity<Worker>()
            .HasIndex(w => w.EmployeeCode)
            .IsUnique();

        // SQLite cannot translate ORDER BY on decimal columns unless converted to double
        if (Database.IsSqlite())
        {
            modelBuilder.Entity<Worker>()
                .Property(w => w.MobilityAllowanceRate)
                .HasConversion<double>();

            modelBuilder.Entity<WorkerTransferOrder>()
                .Property(o => o.EstimatedCost)
                .HasConversion<double>();
            modelBuilder.Entity<WorkerTransferOrder>()
                .Property(o => o.PreventedPenaltyAmount)
                .HasConversion<double>();

            modelBuilder.Entity<MaterialTransferOrder>()
                .Property(o => o.EstimatedCost)
                .HasConversion<double>();
            modelBuilder.Entity<MaterialTransferOrder>()
                .Property(o => o.PreventedPenaltyAmount)
                .HasConversion<double>();

            modelBuilder.Entity<ExternalTelemetryAlert>()
                .Property(a => a.RiskPenaltyAmount)
                .HasConversion<double>();

            modelBuilder.Entity<OperationalKpi>()
                .Property(k => k.TotalAvoidedPenaltyEur)
                .HasConversion<double>();
            modelBuilder.Entity<OperationalKpi>()
                .Property(k => k.TotalEmergencyLogisticsCostEur)
                .HasConversion<double>();
        }
    }
}
