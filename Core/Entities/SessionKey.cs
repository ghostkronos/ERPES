using System.ComponentModel.DataAnnotations;

namespace ERPES.ControlTower.Core.Entities;

/// <summary>A key that protects session cookies; stored so sign-ins survive a restart. Never sent to clients.</summary>
public class SessionKey
{
    public int Id { get; set; }

    [MaxLength(200)]
    public string FriendlyName { get; set; } = string.Empty;

    public string Xml { get; set; } = string.Empty;
}
