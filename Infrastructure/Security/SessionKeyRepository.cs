using System.Xml.Linq;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.AspNetCore.DataProtection.Repositories;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace ERPES.ControlTower.Infrastructure.Security;

/// <summary>
/// Keeps the cookie keys in the database: the container's disk is lost on every restart, which would sign
/// everyone out. Without the table (migration not run yet) keys stay in memory and the app still works.
/// </summary>
public sealed class SessionKeyRepository(IServiceScopeFactory scopes, ILogger<SessionKeyRepository> logger) : IXmlRepository
{
    private readonly List<XElement> _memoryOnly = [];

    public IReadOnlyCollection<XElement> GetAllElements()
    {
        try
        {
            using var scope = scopes.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            return db.SessionKeys.AsNoTracking().OrderBy(k => k.Id).Select(k => k.Xml)
                .AsEnumerable().Select(xml => XElement.Parse(xml)).ToList();
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            logger.LogWarning("Table SessionKeys is missing: a restart will sign everyone out. Run Infrastructure/Data/supabase_migration.sql.");
            lock (_memoryOnly) return _memoryOnly.Select(e => new XElement(e)).ToList();
        }
    }

    public void StoreElement(XElement element, string friendlyName)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.SessionKeys.Add(new SessionKey
            {
                FriendlyName = friendlyName,
                Xml = element.ToString(SaveOptions.DisableFormatting)
            });
            db.SaveChanges();
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UndefinedTable })
        {
            lock (_memoryOnly) _memoryOnly.Add(new XElement(element));
        }
    }
}
