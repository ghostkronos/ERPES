using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Channels;
using ERPES.ControlTower.Infrastructure.Data;
using ERPES.ControlTower.Infrastructure.Security;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace ERPES.ControlTower.Controllers;

/// <summary>Administrator-only user listing and role management.</summary>
[ApiController]
[Route("api/v1/users")]
[Authorize(Policy = Policies.Administer)]
public class UsersController : ControllerBase
{
    private readonly ApplicationDbContext _dbContext;
    private readonly ILogger<UsersController> _logger;

    private readonly IngestionChannel _ingestionChannel;
    private readonly IConfiguration _configuration;

    public UsersController(
        ApplicationDbContext dbContext,
        ILogger<UsersController> logger,
        IngestionChannel ingestionChannel,
        IConfiguration configuration)
    {
        _dbContext = dbContext;
        _logger = logger;
        _ingestionChannel = ingestionChannel;
        _configuration = configuration;
    }

    /// <summary>Lists all accounts.</summary>
    [HttpGet]
    public async Task<ActionResult<List<UserDto>>> GetUsers()
    {
        var users = await _dbContext.AppUsers.OrderBy(u => u.Id).ToListAsync();
        return Ok(users.Select(ToDto).ToList());
    }

    private UserDto ToDto(AppUser user) =>
        UserDto.From(user) with { IsOwner = AdminBootstrapper.IsOwner(_configuration, user) };

    /// <summary>Changes a user's role under the mutation lock.</summary>
    [HttpPut("{id:int}/role")]
    public Task<IActionResult> ChangeRole(int id, [FromBody] ChangeRoleDto dto) =>
        _ingestionChannel.RunExclusiveAsync(() => ApplyRoleChangeAsync(id, dto));

    // Guards: caller still admin, valid role, no self-change, owner stays admin.
    private async Task<IActionResult> ApplyRoleChangeAsync(int id, ChangeRoleDto dto)
    {
        // Re-checked inside the lock: a parallel request may have just demoted the caller.
        var callerId = User.GetUserId();
        if (!await _dbContext.AppUsers.AnyAsync(u => u.Id == callerId && u.Role == UserRoles.Admin))
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "Bu işlem için yetkiniz yok." });

        if (!UserRoles.All.Contains(dto.Role))
            return BadRequest(new { error = "Geçersiz rol." });

        // With the caller check above, blocking self-changes keeps at least one administrator.
        if (id == callerId)
            return BadRequest(new { error = "Kendi rolünüzü değiştiremezsiniz." });

        var user = await _dbContext.AppUsers.FindAsync(id);
        if (user == null)
            return NotFound(new { error = "Kullanıcı bulunamadı." });

        if (dto.Role != UserRoles.Admin && user.Role == UserRoles.Admin && AdminBootstrapper.IsOwner(_configuration, user))
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "Ana yönetici hesabının rolü değiştirilemez." });

        // Audit only real changes.
        if (user.Role != dto.Role)
        {
            _dbContext.AuditEntries.Add(AuditEntry.By(User.GetActor(), AuditActions.RoleChanged,
                $"{user.FullName}: {user.Role} → {dto.Role}"));
        }
        user.Role = dto.Role;
        await _dbContext.SaveChangesAsync();
        _logger.LogInformation("Role changed: UserId={UserId}, Role={Role}, ChangedBy={AdminId}",
            user.Id, user.Role, callerId);

        return Ok(ToDto(user));
    }
}
