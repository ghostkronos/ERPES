using System.ComponentModel.DataAnnotations;
using ERPES.ControlTower.Core.DTOs;
using ERPES.ControlTower.Core.Entities;
using ERPES.ControlTower.Infrastructure.Data;
using Microsoft.AspNetCore.Identity;

namespace ERPES.ControlTower.Infrastructure.Security;

/// <summary>
/// Creates the first administrator from Admin:Email / Admin:Password. Does nothing once any admin exists.
/// </summary>
public static class AdminBootstrapper
{
    public static void EnsureAdmin(
        ApplicationDbContext db,
        IPasswordHasher<AppUser> hasher,
        IConfiguration configuration,
        ILogger logger)
    {
        if (db.AppUsers.Any(u => u.Role == UserRoles.Admin)) return;

        var email = configuration["Admin:Email"];
        var password = configuration["Admin:Password"];
        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrEmpty(password))
        {
            logger.LogWarning("No administrator exists. Set Admin__Email and Admin__Password to create one.");
            return;
        }

        var candidate = new RegisterDto { FullName = "Sistem Yöneticisi", Email = email.Trim(), Password = password };
        var errors = new List<ValidationResult>();
        if (!Validator.TryValidateObject(candidate, new ValidationContext(candidate), errors, validateAllProperties: true))
        {
            logger.LogError("Administrator was not created: {Reason}",
                string.Join(" ", errors.Select(e => e.ErrorMessage)));
            return;
        }

        var normalized = AppUser.NormalizeEmail(email);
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
