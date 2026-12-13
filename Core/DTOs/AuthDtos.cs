using System.ComponentModel.DataAnnotations;
using ERPES.ControlTower.Core.Entities;

namespace ERPES.ControlTower.Core.DTOs;

public static class PasswordPolicy
{
    public const int MinLength = 8;
    public const int MaxLength = 128;
    public const string Pattern = @"^(?=.*\p{L})(?=.*\d).*$";
    public const string Message = "Parola en az 8 karakter olmalı, en az bir harf ve bir rakam içermelidir.";
}

public class RegisterDto
{
    [Required(ErrorMessage = "Ad soyad zorunludur.")]
    [StringLength(120, MinimumLength = 2, ErrorMessage = "Ad soyad 2-120 karakter olmalıdır.")]
    public string FullName { get; set; } = string.Empty;

    [Required(ErrorMessage = "E-posta zorunludur.")]
    [EmailAddress(ErrorMessage = "Geçerli bir e-posta adresi girin.")]
    [StringLength(200, ErrorMessage = "E-posta çok uzun.")]
    public string Email { get; set; } = string.Empty;

    [Required(ErrorMessage = "Parola zorunludur.")]
    [StringLength(PasswordPolicy.MaxLength, MinimumLength = PasswordPolicy.MinLength, ErrorMessage = PasswordPolicy.Message)]
    [RegularExpression(PasswordPolicy.Pattern, ErrorMessage = PasswordPolicy.Message)]
    public string Password { get; set; } = string.Empty;
}

public class LoginDto
{
    [Required(ErrorMessage = "E-posta zorunludur.")]
    [StringLength(200)]
    public string Email { get; set; } = string.Empty;

    [Required(ErrorMessage = "Parola zorunludur.")]
    [StringLength(PasswordPolicy.MaxLength)]
    public string Password { get; set; } = string.Empty;
}

public class ChangePasswordDto
{
    [Required(ErrorMessage = "Mevcut parola zorunludur.")]
    [StringLength(PasswordPolicy.MaxLength)]
    public string CurrentPassword { get; set; } = string.Empty;

    [Required(ErrorMessage = "Yeni parola zorunludur.")]
    [StringLength(PasswordPolicy.MaxLength, MinimumLength = PasswordPolicy.MinLength, ErrorMessage = PasswordPolicy.Message)]
    [RegularExpression(PasswordPolicy.Pattern, ErrorMessage = PasswordPolicy.Message)]
    public string NewPassword { get; set; } = string.Empty;
}

public class ChangeRoleDto
{
    [Required(ErrorMessage = "Rol zorunludur.")]
    public string Role { get; set; } = string.Empty;
}

public record UserDto(int Id, string Email, string FullName, string Role, DateTime CreatedAt, bool IsOwner = false,
    bool IsGuest = false)
{
    public const string GuestName = "Misafir";

    public static UserDto Guest() =>
        new(0, string.Empty, GuestName, UserRoles.Viewer, DateTime.UtcNow, IsGuest: true);

    public static UserDto From(AppUser user) =>
        new(user.Id, user.Email, user.FullName, user.Role, user.CreatedAt);
}
