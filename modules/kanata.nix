{ self, ... }:
let
  port = 5829;
in
{
  flake.nixosModules.core =
    { ... }:
    {
      hardware.uinput.enable = true;
      users.users.${self.username}.extraGroups = [
        "input"
        "uinput"
      ];
      environment.variables.GTK_IM_MODULE = "simple"; # Enables dead keys in GTK apps
      services.kanata = {
        enable = true;
        keyboards.default = {
          extraDefCfg = ''
            process-unmapped-keys yes
          '';
          config = ''
            (defsrc
              esc
              grv  1    2    3    4    5    6    7    8    9    0    -    =    bspc
              tab  q    w    e    r    t    y    u    i    o    p    [    ]    \
              caps a    s    d    f    g    h    j    k    l    ;    '    ret
              lsft z    x    c    v    b    n    m    ,    .    /    rsft
              lctl lmet lalt           spc            ralt rmet rctl
            )

            (defvar
              tap-time 200
              hold-time 200
            )

            (defalias
              spc (tap-hold $tap-time $hold-time spc ralt)
              toggle-gaming (switch
                ((layer default)) (layer-switch gaming) break
                ((layer gaming)) (layer-switch default) break
              )
              toggle-esc (switch
                ((and (input real lctl) (input real lmet))) @toggle-gaming break
                () esc break
              )
              caps (fork esc caps (lsft rsft))

              a (tap-hold $tap-time $hold-time a lalt)
              s (tap-hold $tap-time $hold-time s lmet)
              d (tap-hold $tap-time $hold-time d lctl)
              f (tap-hold $tap-time $hold-time f lsft)
              j (tap-hold $tap-time $hold-time j rsft)
              k (tap-hold $tap-time $hold-time k rctl)
              l (tap-hold $tap-time $hold-time l rmet)
              ; (tap-hold $tap-time $hold-time ; lalt)
             )

            (deflayer default
              @toggle-esc
              grv   1    2    3    4    5    6    7    8    9    0    -    =    bspc
              tab   q    w    e    r    t    y    u    i    o    p    [    ]    \
              @caps @a   @s   @d   @f   g    h    @j   @k   @l   @;   '    ret
              lsft  z    x    c    v    b    n    m    ,    .    /    rsft
              lctl  lmet lalt           @spc           ralt rmet rctl
            )

            (deflayer gaming
              @toggle-esc
              grv   1    2    3    4    5    6    7    8    9    0    -    =    bspc
              tab   q    w    e    r    t    y    u    i    o    p    [    ]    \
              @caps a    s    d    f    g    h    j    k    l    ;    '    ret
              lsft  z    x    c    v    b    n    m    ,    .    /    rsft
              lctl  lmet lalt           spc           ralt rmet rctl
            )
          '';
        };
      };
    };

  flake.nixosModules.gui =
    { config, lib, ... }:
    {
      services.kanata.keyboards.default.port = port;

      # Kanata's TCP API has no authentication. Share it through a user-owned socket.
      systemd.services.kanata-default.serviceConfig.PrivateNetwork = lib.mkForce true;
      systemd.sockets.kanata-profile = {
        wantedBy = [ "sockets.target" ];
        socketConfig = {
          ListenStream = "/run/kanata-profile.sock";
          SocketUser = self.username;
          SocketMode = "0600";
          RemoveOnStop = true;
        };
      };
      systemd.services.kanata-profile = {
        after = [ "kanata-default.service" ];
        requisite = [ "kanata-default.service" ];
        partOf = [ "kanata-default.service" ];
        unitConfig.JoinsNamespaceOf = "kanata-default.service";
        serviceConfig = {
          Type = "notify";
          DynamicUser = true;
          PrivateNetwork = true;
          ExecStart = "${config.systemd.package}/lib/systemd/systemd-socket-proxyd --exit-idle-time=2s 127.0.0.1:${toString port}";
        };
      };
    };
}
