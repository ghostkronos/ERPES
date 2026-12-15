namespace ERPES.ControlTower.Core.Entities;

/// <summary>
/// Dashboard account. Not an API shape: responses use UserDto so the hash never leaves the server.
/// </summary>
public class AppUser
{
    public int Id { get; set; }

    /// <summary>Stored trimmed and lower-cased.</summary>
    public string Email { get; set; } = string.Empty;

    public string FullName { get; set; } = string.Empty;
    public string PasswordHash { get; set; } = string.Empty;
    public string Role { get; set; } = UserRoles.Viewer;

    /// <summary>Rotated on password change; sessions carrying an old value are rejected.</summary>
    public string SecurityStamp { get; set; } = NewStamp();

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public static string NewStamp() => Guid.NewGuid().ToString("N");

    public static string NormalizeEmail(string email) => email.Trim().ToLowerInvariant();
}

/// <summary>Role names stored on AppUser.Role.</summary>
public static class UserRoles
{
    public const string Viewer = "Viewer";
    public const string Operator = "Operator";
    public const string Admin = "Admin";

    public static readonly string[] All = [Viewer, Operator, Admin];
}
