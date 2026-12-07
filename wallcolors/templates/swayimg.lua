-- wallcolors template -> ~/.config/swayimg/colors.lua
-- Generated on every wallpaper change; edit the template, not the output.
-- Colors are 0xAARRGGBB, so alpha goes first (hence the 'strip' filter).

swayimg.text.color = 0xff{{foreground | strip}}
swayimg.text.shadow = 0xff{{background | strip}}

swayimg.viewer.set_window_background(0xff{{background | strip}})
swayimg.viewer.mark_color = 0xff{{accent2 | strip}}

swayimg.gallery.window_color = 0xff{{background | strip}}
swayimg.gallery.unselected_color = 0xff{{surface | strip}}
swayimg.gallery.selected_color = 0xff{{muted | strip}}
swayimg.gallery.border_color = 0xff{{accent | strip}}
swayimg.gallery.mark_color = 0xff{{accent2 | strip}}
