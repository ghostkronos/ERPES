using System.ComponentModel.DataAnnotations;
using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.AspNetCore.Identity;

namespace ERPES.ControlTower.Infrastructure.Security;

/// <summary>
/// Admin:Email is the owner account: it cannot be demoted, and startup creates or restores it from
/// Admin:Password, so nobody else can take that address by registering it.
/// </summary>
public static class AdminBootstrapper
{
    public static bool IsOwner(IConfiguration configuration, AppUser user)
    {
        var email = configuration["Admin:Email"];
        return !string.IsNullOrWhiteSpace(email) && user.Email == AppUser.NormalizeEmail(email);
    }

    public static void EnsureAdmin(
        ApplicationDbContext db,
        IPasswordHasher<AppUser> hasher,
        IConfiguration configuration,
        ILogger logger)
    {
        var email = configuration["Admin:Email"];
        var password = configuration["Admin:Password"];
        var normalized = string.IsNullOrWhiteSpace(email) ? null : AppUser.NormalizeEmail(email);

        if (normalized != null && db.AppUsers.Any(u => u.Email == normalized && u.Role == UserRoles.Admin)) return;

        if (normalized == null || string.IsNullOrEmpty(password))
        {
            if (normalized != null || !db.AppUsers.Any(u => u.Role == UserRoles.Admin))
                logger.LogWarning("The administrator account is missing. Set Admin__Email and Admin__Password to create it.");
            return;
        }

        var candidate = new RegisterDto { FullName = "Sistem Yöneticisi", Email = email!.Trim(), Password = password };
        var errors = new List<ValidationResult>();
        if (!Validator.TryValidateObject(candidate, new ValidationContext(candidate), errors, validateAllProperties: true))
        {
            logger.LogError("Administrator was not created: {Reason}",
                string.Join(" ", errors.Select(e => e.ErrorMessage)));
            return;
        }

        var user = db.AppUsers.FirstOrDefault(u => u.Email == normalized);
        if (user == null)
        {
            user = new AppUser { Email = normalized, FullName = candidate.FullName };
            db.AppUsers.Add(user);
        }

        // Someone may have self-registered this address: replace the password so only the operator keeps access.
        user.Role = UserRoles.Admin;
        user.PasswordHash = hasher.HashPassword(user, password);
        user.SecurityStamp = AppUser.NewStamp();
        db.SaveChanges();
        logger.LogInformation("Administrator account is ready.");
    }
}
