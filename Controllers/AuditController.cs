using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Controllers;

/// <summary>Read-only: entries are written by the operations that change state.</summary>
[ApiController]
[Route("api/v1/audit")]
[Authorize(Policy = Policies.Operate)]
public class AuditController : ControllerBase
{
    private readonly ApplicationDbContext _dbContext;

    public AuditController(ApplicationDbContext dbContext) => _dbContext = dbContext;

    /// <summary>Returns the latest audit entries (1-500, default 100).</summary>
    [HttpGet]
    public async Task<ActionResult<List<AuditEntry>>> GetEntries([FromQuery] int take = 100) =>
        Ok(await _dbContext.AuditEntries
            .OrderByDescending(e => e.Id)
            .Take(Math.Clamp(take, 1, 500))
            .ToListAsync());
}
